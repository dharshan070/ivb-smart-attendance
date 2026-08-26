-- IVB Smart Attendance — Migration 22
-- Student and staff administration.
--
-- Every mutation here is capability-gated inside the function, writes its audit row in the
-- same transaction, and — for staff — refuses the two changes that could lock the college
-- out of its own system.

-- ---------------------------------------------------------------------------
-- Students
-- ---------------------------------------------------------------------------
create or replace function public.ivb_may_manage_students(p_actor_id uuid)
returns boolean
language sql stable set search_path = ''
as $$
  select exists (
    select 1 from public.faculty f
     where f.id = p_actor_id and f.status = 'active'
       and (f.base_role = 'admin' or 'MANAGE_STUDENTS' = any (public.resolve_capabilities(p_actor_id)))
  );
$$;

create or replace function public.ivb_may_reset_student_pin(p_actor_id uuid)
returns boolean
language sql stable set search_path = ''
as $$
  -- Deliberately separate from MANAGE_STUDENTS. Resetting a PIN is the impersonation lever:
  -- whoever can do it can sign in as any student and earn their attendance.
  select exists (
    select 1 from public.faculty f
     where f.id = p_actor_id and f.status = 'active'
       and (f.base_role = 'admin' or 'RESET_STUDENT_PIN' = any (public.resolve_capabilities(p_actor_id)))
  );
$$;

create or replace function public.ivb_list_students(
  p_actor_id uuid,
  p_search   text default null,
  p_limit    int  default 100,
  p_offset   int  default 0
) returns jsonb
language plpgsql stable set search_path = ''
as $$
declare
  v_needle text := nullif(btrim(coalesce(p_search, '')), '');
begin
  if not public.ivb_may_manage_students(p_actor_id) then
    return jsonb_build_object('ok', false, 'error', 'FORBIDDEN',
      'message', 'You do not have access to student records.');
  end if;

  return jsonb_build_object(
    'ok', true,
    'may_reset_pin', public.ivb_may_reset_student_pin(p_actor_id),
    'total', (select count(*) from public.students s
               where v_needle is null
                  or s.roll_number ilike '%' || v_needle || '%'
                  or s.full_name  ilike '%' || v_needle || '%'),
    'students', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id',            s.id,
               'roll_number',   s.roll_number,
               'full_name',     s.full_name,
               'department',    s.department,
               'class_name',    s.class_name,
               'email',         s.email,
               'status',        s.status,
               -- Enough to tell "never set up" from "set up and in use" without ever
               -- exposing anything about the secret itself.
               'has_credential', c.secret_hash is not null,
               'must_reset',     coalesce(c.must_reset, true),
               'last_login_at',  c.last_login_at
             ) order by s.roll_number)
        from (
          select s2.* from public.students s2
           where v_needle is null
              or s2.roll_number ilike '%' || v_needle || '%'
              or s2.full_name  ilike '%' || v_needle || '%'
           order by s2.roll_number
           limit greatest(1, least(p_limit, 500)) offset greatest(0, p_offset)
        ) s
        left join public.auth_credentials c
               on c.principal_type = 'student' and c.principal_id = s.id
    ), '[]'::jsonb)
  );
end;
$$;

create or replace function public.ivb_upsert_student(
  p_actor_id    uuid,
  p_student_id  uuid,
  p_roll_number text,
  p_full_name   text,
  p_department  text,
  p_class_name  text,
  p_email       text,
  p_status      text
) returns jsonb
language plpgsql set search_path = ''
as $$
declare
  v_before jsonb;
  v_id     uuid;
begin
  if not public.ivb_may_manage_students(p_actor_id) then
    return jsonb_build_object('ok', false, 'error', 'FORBIDDEN',
      'message', 'You do not have access to student records.');
  end if;

  if btrim(coalesce(p_roll_number, '')) = '' or btrim(coalesce(p_full_name, '')) = '' then
    return jsonb_build_object('ok', false, 'error', 'INCOMPLETE',
      'message', 'A roll number and a name are both required.');
  end if;

  if p_status not in ('active', 'inactive') then
    return jsonb_build_object('ok', false, 'error', 'BAD_STATUS', 'message', 'Unknown status.');
  end if;

  begin
    if p_student_id is null then
      insert into public.students (roll_number, full_name, department, class_name, email, status)
      values (btrim(p_roll_number), btrim(p_full_name),
              nullif(btrim(coalesce(p_department, '')), ''),
              nullif(btrim(coalesce(p_class_name, '')), ''),
              nullif(btrim(coalesce(p_email, '')), ''),
              p_status)
      returning id into v_id;

      insert into public.audit_logs (actor_type, actor_id, action, entity_type, entity_id, after)
      values ('faculty', p_actor_id, 'STUDENT_CREATED', 'student', v_id,
              jsonb_build_object('roll_number', btrim(p_roll_number), 'full_name', btrim(p_full_name)));
    else
      select to_jsonb(s) into v_before from public.students s where s.id = p_student_id;
      if v_before is null then
        return jsonb_build_object('ok', false, 'error', 'NOT_FOUND', 'message', 'No such student.');
      end if;

      update public.students
         set roll_number = btrim(p_roll_number),
             full_name   = btrim(p_full_name),
             department  = nullif(btrim(coalesce(p_department, '')), ''),
             class_name  = nullif(btrim(coalesce(p_class_name, '')), ''),
             email       = nullif(btrim(coalesce(p_email, '')), ''),
             status      = p_status
       where id = p_student_id
      returning id into v_id;

      insert into public.audit_logs (actor_type, actor_id, action, entity_type, entity_id, before, after)
      values ('faculty', p_actor_id, 'STUDENT_UPDATED', 'student', v_id,
              v_before, (select to_jsonb(s) from public.students s where s.id = v_id));
    end if;
  exception when unique_violation then
    return jsonb_build_object('ok', false, 'error', 'DUPLICATE_ROLL',
      'message', 'That roll number already belongs to another student.');
  end;

  return jsonb_build_object('ok', true, 'id', v_id);
end;
$$;

-- The PIN itself is generated and hashed by the SERVER before this is called. This function
-- never sees a plaintext secret, and neither does the audit log.
create or replace function public.ivb_reset_student_pin(
  p_actor_id   uuid,
  p_student_id uuid,
  p_pin_hash   text
) returns jsonb
language plpgsql set search_path = ''
as $$
declare
  v_roll text;
begin
  if not public.ivb_may_reset_student_pin(p_actor_id) then
    return jsonb_build_object('ok', false, 'error', 'FORBIDDEN',
      'message', 'You do not have access to reset a student PIN.');
  end if;

  select roll_number into v_roll from public.students where id = p_student_id;
  if v_roll is null then
    return jsonb_build_object('ok', false, 'error', 'NOT_FOUND', 'message', 'No such student.');
  end if;

  insert into public.auth_credentials (principal_type, principal_id, secret_type, secret_hash, must_reset)
  values ('student', p_student_id, 'PIN', p_pin_hash, true)
  on conflict (principal_type, principal_id) do update
    set secret_hash     = excluded.secret_hash,
        -- Issued, not chosen: the student must replace it on first use.
        must_reset      = true,
        failed_attempts = 0,
        locked_until    = null;

  -- Recorded because it is the impersonation lever. Who reset whose PIN, and when, is
  -- exactly the question asked after a disputed attendance record.
  insert into public.audit_logs (actor_type, actor_id, action, entity_type, entity_id, after)
  values ('faculty', p_actor_id, 'STUDENT_PIN_RESET', 'student', p_student_id,
          jsonb_build_object('roll_number', v_roll, 'must_reset', true));

  return jsonb_build_object('ok', true);
end;
$$;

-- ---------------------------------------------------------------------------
-- Staff
--
-- MANAGE_FACULTY is non-grantable, so in practice these are base-role admins only. The
-- checks below say so directly rather than relying on that invariant holding forever.
-- ---------------------------------------------------------------------------
create or replace function public.ivb_list_staff(p_actor_id uuid)
returns jsonb
language plpgsql stable set search_path = ''
as $$
begin
  if not exists (select 1 from public.faculty f
                  where f.id = p_actor_id and f.status = 'active' and f.base_role = 'admin') then
    return jsonb_build_object('ok', false, 'error', 'FORBIDDEN',
      'message', 'Only an administrator can manage staff accounts.');
  end if;

  return jsonb_build_object(
    'ok', true,
    'active_admins', (select count(*) from public.faculty
                       where base_role = 'admin' and status = 'active'),
    'staff', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id',              f.id,
               'full_name',       f.full_name,
               'email',           f.email,
               'staff_code',      f.staff_code,
               'department',      f.department,
               'base_role',       f.base_role,
               'status',          f.status,
               'is_self',         f.id = p_actor_id,
               'has_credential',  c.secret_hash is not null,
               'must_reset',      coalesce(c.must_reset, true),
               'totp_enrolled',   c.totp_enrolled_at is not null,
               'last_login_at',   c.last_login_at,
               'granted',         coalesce((
                 select jsonb_agg(g.capability_code order by g.capability_code)
                   from public.capability_grants g
                  where g.faculty_id = f.id and g.revoked_at is null), '[]'::jsonb)
             ) order by f.full_name)
        from public.faculty f
        left join public.auth_credentials c
               on c.principal_type = 'faculty' and c.principal_id = f.id
    ), '[]'::jsonb)
  );
end;
$$;

create or replace function public.ivb_upsert_staff(
  p_actor_id   uuid,
  p_faculty_id uuid,
  p_full_name  text,
  p_email      text,
  p_staff_code text,
  p_department text,
  p_base_role  text,
  p_status     text
) returns jsonb
language plpgsql set search_path = ''
as $$
declare
  v_before        record;
  v_id            uuid;
  v_active_admins int;
begin
  if not exists (select 1 from public.faculty f
                  where f.id = p_actor_id and f.status = 'active' and f.base_role = 'admin') then
    return jsonb_build_object('ok', false, 'error', 'FORBIDDEN',
      'message', 'Only an administrator can manage staff accounts.');
  end if;

  if p_base_role not in ('faculty', 'admin') then
    return jsonb_build_object('ok', false, 'error', 'BAD_ROLE', 'message', 'Unknown role.');
  end if;
  if p_status not in ('active', 'inactive') then
    return jsonb_build_object('ok', false, 'error', 'BAD_STATUS', 'message', 'Unknown status.');
  end if;
  if btrim(coalesce(p_full_name, '')) = '' or btrim(coalesce(p_email, '')) = '' then
    return jsonb_build_object('ok', false, 'error', 'INCOMPLETE',
      'message', 'A name and an email are both required.');
  end if;

  if p_faculty_id is not null then
    select * into v_before from public.faculty where id = p_faculty_id;
    if not found then
      return jsonb_build_object('ok', false, 'error', 'NOT_FOUND', 'message', 'No such staff member.');
    end if;

    -- THE LOCKOUT GUARD. Demoting or deactivating the last active administrator would leave
    -- the college with no way to grant anyone anything, and no way back in — there is
    -- deliberately no "become admin" endpoint to rescue it with.
    if v_before.base_role = 'admin' and v_before.status = 'active'
       and (p_base_role <> 'admin' or p_status <> 'active') then
      select count(*) into v_active_admins
        from public.faculty where base_role = 'admin' and status = 'active';

      if v_active_admins <= 1 then
        return jsonb_build_object('ok', false, 'error', 'LAST_ADMIN',
          'message', 'This is the only active administrator. Promote someone else first, '
                     'otherwise nobody could administer the system afterwards.');
      end if;
    end if;

    -- An admin removing their OWN admin rights mid-session is almost always a mistake, and
    -- it is unrecoverable without a second admin. Make them act through someone else.
    if p_faculty_id = p_actor_id and (p_base_role <> 'admin' or p_status <> 'active') then
      return jsonb_build_object('ok', false, 'error', 'SELF_DEMOTE',
        'message', 'You cannot remove your own administrator access. Ask another administrator.');
    end if;
  end if;

  begin
    if p_faculty_id is null then
      insert into public.faculty (full_name, email, staff_code, department, base_role, status)
      values (btrim(p_full_name), lower(btrim(p_email)),
              nullif(btrim(coalesce(p_staff_code, '')), ''),
              nullif(btrim(coalesce(p_department, '')), ''),
              p_base_role, p_status)
      returning id into v_id;

      insert into public.audit_logs (actor_type, actor_id, action, entity_type, entity_id, after)
      values ('faculty', p_actor_id, 'STAFF_CREATED', 'faculty', v_id,
              jsonb_build_object('email', lower(btrim(p_email)), 'base_role', p_base_role));
    else
      update public.faculty
         set full_name  = btrim(p_full_name),
             email      = lower(btrim(p_email)),
             staff_code = nullif(btrim(coalesce(p_staff_code, '')), ''),
             department = nullif(btrim(coalesce(p_department, '')), ''),
             base_role  = p_base_role,
             status     = p_status
       where id = p_faculty_id
      returning id into v_id;

      insert into public.audit_logs (actor_type, actor_id, action, entity_type, entity_id, before, after)
      values ('faculty', p_actor_id, 'STAFF_UPDATED', 'faculty', v_id,
              jsonb_build_object('email', v_before.email, 'base_role', v_before.base_role,
                                 'status', v_before.status),
              jsonb_build_object('email', lower(btrim(p_email)), 'base_role', p_base_role,
                                 'status', p_status));
    end if;
  exception when unique_violation then
    return jsonb_build_object('ok', false, 'error', 'DUPLICATE',
      'message', 'That email or staff code already belongs to another staff member.');
  end;

  return jsonb_build_object('ok', true, 'id', v_id);
end;
$$;

create or replace function public.ivb_reset_staff_secret(
  p_actor_id      uuid,
  p_faculty_id    uuid,
  p_secret_hash   text,
  p_clear_2fa     boolean default false
) returns jsonb
language plpgsql set search_path = ''
as $$
declare
  v_email text;
begin
  if not exists (select 1 from public.faculty f
                  where f.id = p_actor_id and f.status = 'active' and f.base_role = 'admin') then
    return jsonb_build_object('ok', false, 'error', 'FORBIDDEN',
      'message', 'Only an administrator can reset staff credentials.');
  end if;

  select email into v_email from public.faculty where id = p_faculty_id;
  if v_email is null then
    return jsonb_build_object('ok', false, 'error', 'NOT_FOUND', 'message', 'No such staff member.');
  end if;

  insert into public.auth_credentials (principal_type, principal_id, secret_type, secret_hash, must_reset)
  values ('faculty', p_faculty_id, 'PASSWORD', p_secret_hash, true)
  on conflict (principal_type, principal_id) do update
    set secret_hash     = excluded.secret_hash,
        must_reset      = true,
        failed_attempts = 0,
        locked_until    = null,
        -- Clearing 2FA is how a locked-out admin gets back in: a SECOND admin does it, and
        -- it is written down. There is deliberately no self-service 2FA bypass.
        totp_secret_encrypted = case when p_clear_2fa then null else public.auth_credentials.totp_secret_encrypted end,
        totp_enrolled_at      = case when p_clear_2fa then null else public.auth_credentials.totp_enrolled_at end,
        recovery_codes_hashed = case when p_clear_2fa then null else public.auth_credentials.recovery_codes_hashed end;

  insert into public.audit_logs (actor_type, actor_id, action, entity_type, entity_id, after)
  values ('faculty', p_actor_id,
          case when p_clear_2fa then 'STAFF_CREDENTIAL_AND_2FA_RESET' else 'STAFF_CREDENTIAL_RESET' end,
          'faculty', p_faculty_id,
          jsonb_build_object('email', v_email, 'cleared_2fa', p_clear_2fa));

  return jsonb_build_object('ok', true);
end;
$$;

-- ---------------------------------------------------------------------------
do $$
declare fn text;
begin
  foreach fn in array array[
    'public.ivb_may_manage_students(uuid)',
    'public.ivb_may_reset_student_pin(uuid)',
    'public.ivb_list_students(uuid, text, int, int)',
    'public.ivb_upsert_student(uuid, uuid, text, text, text, text, text, text)',
    'public.ivb_reset_student_pin(uuid, uuid, text)',
    'public.ivb_list_staff(uuid)',
    'public.ivb_upsert_staff(uuid, uuid, text, text, text, text, text, text)',
    'public.ivb_reset_staff_secret(uuid, uuid, text, boolean)'
  ] loop
    execute format('revoke execute on function %s from public, anon, authenticated', fn);
    execute format('grant execute on function %s to service_role', fn);
  end loop;
end;
$$;;
