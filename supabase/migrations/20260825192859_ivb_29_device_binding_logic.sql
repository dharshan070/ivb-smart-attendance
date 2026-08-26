-- IVB Smart Attendance — Migration 29
-- The device-binding decision, and the approval flow.

-- ---------------------------------------------------------------------------
-- Settings
-- ---------------------------------------------------------------------------
create or replace function public.ivb_get_setting(p_key text)
returns jsonb
language sql stable set search_path = ''
as $$ select value from public.app_settings where key = p_key $$;

create or replace function public.ivb_list_settings(p_actor_id uuid)
returns jsonb
language plpgsql stable set search_path = ''
as $$
begin
  if not exists (select 1 from public.faculty f
                  where f.id = p_actor_id and f.status = 'active' and f.base_role = 'admin') then
    return jsonb_build_object('ok', false, 'error', 'FORBIDDEN',
      'message', 'Only an administrator can change these settings.');
  end if;

  return jsonb_build_object('ok', true, 'settings', coalesce((
    select jsonb_agg(jsonb_build_object(
             'key', s.key, 'value', s.value, 'label', s.label,
             'description', s.description, 'updated_at', s.updated_at,
             'updated_by', f.full_name) order by s.key)
      from public.app_settings s
      left join public.faculty f on f.id = s.updated_by
  ), '[]'::jsonb));
end;
$$;

create or replace function public.ivb_set_setting(p_actor_id uuid, p_key text, p_value jsonb)
returns jsonb
language plpgsql set search_path = ''
as $$
declare v_before jsonb;
begin
  if not exists (select 1 from public.faculty f
                  where f.id = p_actor_id and f.status = 'active' and f.base_role = 'admin') then
    return jsonb_build_object('ok', false, 'error', 'FORBIDDEN',
      'message', 'Only an administrator can change these settings.');
  end if;

  select value into v_before from public.app_settings where key = p_key;
  if v_before is null then
    return jsonb_build_object('ok', false, 'error', 'NO_SUCH_SETTING');
  end if;

  if p_key = 'student_relogin_policy'
     and p_value #>> '{}' not in ('DEVICE_CHANGE_ONLY', 'ONCE_PER_DAY', 'ANY_RELOGIN') then
    return jsonb_build_object('ok', false, 'error', 'BAD_VALUE',
      'message', 'Unknown policy.');
  end if;

  update public.app_settings
     set value = p_value, updated_at = now(), updated_by = p_actor_id
   where key = p_key;

  -- A setting that silently loosened a rule is indistinguishable from a bug when someone
  -- later asks why attendance looks wrong.
  insert into public.audit_logs (actor_type, actor_id, action, entity_type, entity_id, before, after)
  values ('faculty', p_actor_id, 'SETTING_CHANGED', 'app_setting', null,
          jsonb_build_object('key', p_key, 'value', v_before),
          jsonb_build_object('key', p_key, 'value', p_value));

  return jsonb_build_object('ok', true);
end;
$$;

-- ---------------------------------------------------------------------------
-- ivb_check_student_device — the whole login gate, in one place.
--
-- Called AFTER the PIN has been verified. Returns what the login route should do.
--
-- A refusal here is NOT a credential failure. The caller must not touch
-- auth_credentials.failed_attempts for it: a student with a new phone getting locked out
-- on top of being blocked would see "invalid credentials" and have no idea why.
-- ---------------------------------------------------------------------------
create or replace function public.ivb_check_student_device(
  p_student_id      uuid,
  p_fingerprint     text,
  p_user_agent      text
) returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_policy      text;
  v_device      record;
  v_request     record;
  v_last_logout timestamptz;
  v_last_login  timestamptz;
  v_last_ok     timestamptz;
  v_kind        text;
  v_id          uuid;
begin
  if p_fingerprint is null or p_fingerprint = '' then
    -- No fingerprint means the client did not send one. Fail closed rather than binding
    -- an empty string, which would then "match" every other device that also sent nothing.
    return jsonb_build_object('decision', 'BLOCKED', 'error', 'NO_DEVICE_FINGERPRINT');
  end if;

  v_policy := coalesce(public.ivb_get_setting('student_relogin_policy') #>> '{}',
                       'DEVICE_CHANGE_ONLY');

  select * into v_device
    from public.student_devices
   where student_id = p_student_id and revoked_at is null;

  -- ---- First ever sign-in: bind this device -----------------------------
  if not found then
    insert into public.student_devices (student_id, device_fingerprint_hash, label)
    values (p_student_id, p_fingerprint, left(coalesce(p_user_agent, 'unknown'), 120));

    insert into public.audit_logs (actor_type, actor_id, action, entity_type, entity_id, after)
    values ('student', p_student_id, 'DEVICE_BOUND', 'student', p_student_id,
            jsonb_build_object('user_agent', left(coalesce(p_user_agent, ''), 120)));

    return jsonb_build_object('decision', 'ALLOW', 'bound', true);
  end if;

  -- ---- A different device: always needs approval ------------------------
  if v_device.device_fingerprint_hash <> p_fingerprint then
    v_kind := 'DEVICE_CHANGE';
  else
    -- ---- Same device. Does the policy still want approval? --------------
    if v_policy = 'DEVICE_CHANGE_ONLY' then
      return jsonb_build_object('decision', 'ALLOW');
    end if;

    -- The most recent approval acts as a reset point: anything before it is forgiven.
    select max(decided_at) into v_last_ok
      from public.device_rebind_requests
     where student_id = p_student_id and status = 'APPROVED';

    if v_policy = 'ONCE_PER_DAY' then
      -- Only a DELIBERATE sign-out costs a re-login. An expiry or a staff revocation must
      -- never be mistaken for the student choosing to leave.
      select max(revoked_at) into v_last_logout
        from public.app_sessions
       where principal_type = 'student' and principal_id = p_student_id
         and revoked_reason = 'LOGOUT'
         and revoked_at >= date_trunc('day', now() at time zone 'Asia/Kolkata')
                             at time zone 'Asia/Kolkata';

      if v_last_logout is null or (v_last_ok is not null and v_last_ok > v_last_logout) then
        return jsonb_build_object('decision', 'ALLOW');
      end if;
      v_kind := 'RELOGIN';

    else -- ANY_RELOGIN
      select max(authenticated_at) into v_last_login
        from public.app_sessions
       where principal_type = 'student' and principal_id = p_student_id
         and authenticated_at is not null;

      if v_last_login is null or (v_last_ok is not null and v_last_ok > v_last_login) then
        return jsonb_build_object('decision', 'ALLOW');
      end if;
      v_kind := 'RELOGIN';
    end if;
  end if;

  -- ---- Blocked. Raise or return the open request ------------------------
  select * into v_request
    from public.device_rebind_requests
   where student_id = p_student_id and status = 'PENDING';

  if found then
    -- The fingerprint may have moved on since they first asked; keep the request current
    -- so staff approve the device actually in front of the student.
    update public.device_rebind_requests
       set device_fingerprint_hash = p_fingerprint,
           requested_user_agent    = left(coalesce(p_user_agent, ''), 400),
           kind                    = v_kind
     where id = v_request.id;
    v_id := v_request.id;
  else
    insert into public.device_rebind_requests
      (student_id, device_fingerprint_hash, requested_user_agent, kind)
    values (p_student_id, p_fingerprint, left(coalesce(p_user_agent, ''), 400), v_kind)
    returning id into v_id;
  end if;

  return jsonb_build_object(
    'decision',   'REBIND_REQUIRED',
    'kind',       v_kind,
    'request_id', v_id,
    'policy',     v_policy
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Approval and denial
-- ---------------------------------------------------------------------------
create or replace function public.ivb_may_approve_rebind(p_actor_id uuid)
returns boolean
language sql stable set search_path = ''
as $$
  select exists (
    select 1 from public.faculty f
     where f.id = p_actor_id and f.status = 'active'
       and (f.base_role = 'admin'
            or 'APPROVE_DEVICE_REBIND' = any (public.resolve_capabilities(p_actor_id)))
  );
$$;

create or replace function public.ivb_decide_rebind(
  p_actor_id   uuid,
  p_request_id uuid,
  p_approve    boolean,
  p_note       text
) returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  r        record;
  v_closed int := 0;
begin
  if not public.ivb_may_approve_rebind(p_actor_id) then
    return jsonb_build_object('ok', false, 'error', 'FORBIDDEN',
      'message', 'You do not have access to approve device changes.');
  end if;

  select * into r from public.device_rebind_requests where id = p_request_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'NOT_FOUND');
  end if;
  if r.status <> 'PENDING' then
    -- Never edit a decided row. A re-request is a new row.
    return jsonb_build_object('ok', false, 'error', 'ALREADY_DECIDED',
      'message', 'That request was already ' || lower(r.status) || '.');
  end if;

  update public.device_rebind_requests
     set status        = case when p_approve then 'APPROVED' else 'DENIED' end,
         decided_by    = p_actor_id,
         decided_at    = now(),
         decision_note = nullif(btrim(coalesce(p_note, '')), '')
   where id = p_request_id;

  if p_approve then
    -- Retire the old device rather than deleting it, so "which device was this attendance
    -- taken on" stays answerable.
    update public.student_devices
       set revoked_at = now(), revoked_by = p_actor_id
     where student_id = r.student_id and revoked_at is null
       and device_fingerprint_hash <> r.device_fingerprint_hash;

    insert into public.student_devices (student_id, device_fingerprint_hash, label)
    values (r.student_id, r.device_fingerprint_hash,
            left(coalesce(r.requested_user_agent, 'unknown'), 120))
    on conflict do nothing;

    -- Every existing session ends. If the old phone was lost or lent out, approving a move
    -- must not leave it signed in.
    update public.app_sessions
       set revoked_at = now(), revoked_reason = 'DEVICE_REBIND'
     where principal_type = 'student' and principal_id = r.student_id
       and revoked_at is null;
    get diagnostics v_closed = row_count;
  end if;

  insert into public.audit_logs (actor_type, actor_id, action, entity_type, entity_id, before, after)
  values ('faculty', p_actor_id,
          case when p_approve then 'DEVICE_REBIND_APPROVED' else 'DEVICE_REBIND_DENIED' end,
          'student', r.student_id,
          jsonb_build_object('request_id', p_request_id, 'kind', r.kind),
          jsonb_build_object('sessions_revoked', v_closed, 'note', p_note));

  return jsonb_build_object('ok', true, 'approved', p_approve, 'sessions_revoked', v_closed);
end;
$$;

create or replace function public.ivb_list_rebind_requests(p_actor_id uuid, p_include_decided boolean default false)
returns jsonb
language plpgsql stable set search_path = ''
as $$
begin
  if not public.ivb_may_approve_rebind(p_actor_id) then
    return jsonb_build_object('ok', false, 'error', 'FORBIDDEN',
      'message', 'You do not have access to device change requests.');
  end if;

  return jsonb_build_object('ok', true, 'requests', coalesce((
    select jsonb_agg(jsonb_build_object(
             'id',            q.id,
             'student_id',    st.id,
             'roll_number',   st.roll_number,
             'full_name',     st.full_name,
             'class_name',    st.class_name,
             'kind',          q.kind,
             'status',        q.status,
             'user_agent',    q.requested_user_agent,
             'reason',        q.reason,
             'requested_at',  q.requested_at,
             'decided_at',    q.decided_at,
             'decided_by',    f.full_name,
             'decision_note', q.decision_note,
             -- Has this student changed device before? Repeated moves are the signal
             -- worth looking at, and it is invisible from a single row.
             'previous_devices', (select count(*) from public.student_devices d
                                   where d.student_id = st.id and d.revoked_at is not null)
           ) order by q.requested_at desc)
      from public.device_rebind_requests q
      join public.students st on st.id = q.student_id
      left join public.faculty f on f.id = q.decided_by
     where p_include_decided or q.status = 'PENDING'
  ), '[]'::jsonb));
end;
$$;

-- ---------------------------------------------------------------------------
do $$
declare fn text;
begin
  foreach fn in array array[
    'public.ivb_get_setting(text)',
    'public.ivb_list_settings(uuid)',
    'public.ivb_set_setting(uuid, text, jsonb)',
    'public.ivb_check_student_device(uuid, text, text)',
    'public.ivb_may_approve_rebind(uuid)',
    'public.ivb_decide_rebind(uuid, uuid, boolean, text)',
    'public.ivb_list_rebind_requests(uuid, boolean)'
  ] loop
    execute format('revoke execute on function %s from public, anon, authenticated', fn);
    execute format('grant execute on function %s to service_role', fn);
  end loop;
end;
$$;;
