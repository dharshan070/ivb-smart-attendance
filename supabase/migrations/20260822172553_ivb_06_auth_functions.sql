-- IVB Smart Attendance — Migration 06
-- Session resolution, rate limiting, and capability grants.
--
-- These live in SQL rather than TypeScript for three reasons:
--   1. now() is Postgres's clock — the only clock — so expiry is evaluated where the
--      timestamps live, not by comparing to a JavaScript Date on a drifting edge node.
--   2. Session -> principal -> base_role -> capabilities resolves in ONE round trip on
--      every request, which is what makes a revoke take effect on the very next request.
--   3. A grant and its audit_logs row are one transaction. Neither can exist alone.

-- ---------------------------------------------------------------------------
-- ivb_resolve_session — the authorization resolver, called on EVERY request.
-- Returns NULL for anything that is not a live session belonging to an active principal.
-- ---------------------------------------------------------------------------
create or replace function public.ivb_resolve_session(p_token_hash text)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  s    record;
  st   record;
  f    record;
  caps text[];
begin
  if p_token_hash is null or p_token_hash = '' then
    return null;
  end if;

  select * into s
    from public.app_sessions
   where token_hash = p_token_hash
     and revoked_at is null
     and expires_at > now();

  if not found then
    return null;
  end if;

  if s.principal_type = 'student' then
    select * into st from public.students where id = s.principal_id;
    -- An inactive student resolves to nothing at all: same as no session.
    if not found or st.status <> 'active' then
      return null;
    end if;

    return jsonb_build_object(
      'session_id',     s.id,
      'principal_type', 'student',
      'principal_id',   st.id,
      'is_pending_2fa', s.is_pending_2fa,
      'base_role',      'student',
      -- Students can NEVER hold a capability. Not by grant, not by payload, not by accident.
      'capabilities',   '[]'::jsonb,
      'landing_route',  '/student',
      'server_time',    now(),
      'profile', jsonb_build_object(
        'id',          st.id,
        'full_name',   st.full_name,
        'roll_number', st.roll_number,
        'class_name',  st.class_name,
        'department',  st.department
      )
    );
  end if;

  select * into f from public.faculty where id = s.principal_id;
  if not found or f.status <> 'active' then
    return null;
  end if;

  -- Resolved fresh, every time. Never cached, never in the cookie.
  caps := public.resolve_capabilities(f.id);

  return jsonb_build_object(
    'session_id',     s.id,
    'principal_type', 'faculty',
    'principal_id',   f.id,
    'is_pending_2fa', s.is_pending_2fa,
    'base_role',      f.base_role,
    'capabilities',   to_jsonb(caps),
    'landing_route',  case when f.base_role = 'admin' then '/admin' else '/faculty' end,
    'server_time',    now(),
    'profile', jsonb_build_object(
      'id',         f.id,
      'full_name',  f.full_name,
      'email',      f.email,
      'staff_code', f.staff_code,
      'department', f.department
    )
  );
end;
$$;

comment on function public.ivb_resolve_session(text) is
  'Session -> principal -> base_role -> capabilities, in one round trip, on every request.
   Returns NULL for an expired, revoked, unknown or inactive-principal session. The caller
   must treat NULL as "not signed in" — never as "signed in with no permissions".';

-- ---------------------------------------------------------------------------
-- ivb_create_session
-- ---------------------------------------------------------------------------
create or replace function public.ivb_create_session(
  p_principal_type text,
  p_principal_id   uuid,
  p_token_hash     text,
  p_is_pending_2fa boolean,
  p_user_agent     text,
  p_ip_hash        text,
  p_ttl_minutes    int
) returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_id uuid;
begin
  insert into public.app_sessions (
    token_hash, principal_type, principal_id, is_pending_2fa,
    authenticated_at, expires_at, user_agent, ip_hash
  ) values (
    p_token_hash, p_principal_type, p_principal_id, p_is_pending_2fa,
    case when p_is_pending_2fa then null else now() end,
    now() + make_interval(mins => p_ttl_minutes),
    p_user_agent, p_ip_hash
  )
  returning id into v_id;

  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- ivb_promote_session — a pending-2FA session becomes a full one, in place.
-- ---------------------------------------------------------------------------
create or replace function public.ivb_promote_session(p_token_hash text, p_ttl_minutes int)
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  v_rows int;
begin
  update public.app_sessions
     set is_pending_2fa   = false,
         authenticated_at = now(),
         expires_at       = now() + make_interval(mins => p_ttl_minutes)
   where token_hash = p_token_hash
     and revoked_at is null
     and expires_at > now()
     and is_pending_2fa;

  get diagnostics v_rows = row_count;
  return v_rows = 1;
end;
$$;

-- ---------------------------------------------------------------------------
-- ivb_login_rate_limited
--   5 failed attempts per identifier per 15 minutes
--   20 failed attempts per IP per 15 minutes
-- A locked-out caller gets the same generic message as a wrong secret.
-- ---------------------------------------------------------------------------
create or replace function public.ivb_login_rate_limited(
  p_identifier_hash text,
  p_ip_hash         text
) returns boolean
language sql
stable
set search_path = ''
as $$
  select
    (select count(*) from public.login_attempts
      where identifier_hash = p_identifier_hash
        and outcome <> 'SUCCESS'
        and occurred_at > now() - interval '15 minutes') >= 5
    or
    (p_ip_hash is not null and
     (select count(*) from public.login_attempts
       where ip_hash = p_ip_hash
         and outcome <> 'SUCCESS'
         and occurred_at > now() - interval '15 minutes') >= 20);
$$;

-- ---------------------------------------------------------------------------
-- ivb_set_capability — grant or revoke one capability, with its audit row, atomically.
--
-- This function is the ONLY way a capability changes hands. Every escalation guard the
-- spec asks for is enforced here, in the database, where no crafted request body can
-- route around it.
-- ---------------------------------------------------------------------------
create or replace function public.ivb_set_capability(
  p_actor_id        uuid,
  p_faculty_id      uuid,
  p_capability_code text,
  p_enabled         boolean
) returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_actor    record;
  v_target   record;
  v_cap      record;
  v_existing record;
begin
  -- 1. The actor must be an ACTIVE BASE-ROLE ADMIN. Holding MANAGE_STAFF_ACCESS by grant
  --    is impossible (it is non-grantable), but check base_role directly rather than
  --    trusting that invariant to hold forever.
  select * into v_actor from public.faculty where id = p_actor_id;
  if not found or v_actor.status <> 'active' or v_actor.base_role <> 'admin' then
    return jsonb_build_object('ok', false, 'error', 'FORBIDDEN',
      'message', 'Only an administrator can change staff access.');
  end if;

  -- 2. Nobody edits their own access. An admin already holds everything, so the only
  --    thing self-service could achieve here is confusion or a lockout.
  if p_actor_id = p_faculty_id then
    return jsonb_build_object('ok', false, 'error', 'SELF_GRANT',
      'message', 'You cannot change your own access.');
  end if;

  -- 3. The target must be a faculty row. The FK already makes a student impossible;
  --    this turns that into a clear message instead of a constraint violation.
  select * into v_target from public.faculty where id = p_faculty_id;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'NO_SUCH_STAFF',
      'message', 'No such staff member.');
  end if;

  -- 4. An admin already holds every capability implicitly. Seeding grant rows for one is
  --    how you end up locking out your last administrator.
  if v_target.base_role = 'admin' then
    return jsonb_build_object('ok', false, 'error', 'TARGET_IS_ADMIN',
      'message', 'Administrators already hold every capability.');
  end if;

  -- 5. The capability must exist and be grantable. THIS is the privilege-escalation guard:
  --    MANAGE_FACULTY and MANAGE_STAFF_ACCESS are seeded is_grantable = false, so a teacher
  --    handed every other switch still cannot manufacture an admin.
  select * into v_cap from public.capabilities where code = p_capability_code;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'NO_SUCH_CAPABILITY',
      'message', 'No such capability.');
  end if;
  if not v_cap.is_grantable then
    return jsonb_build_object('ok', false, 'error', 'NOT_GRANTABLE',
      'message', coalesce(v_cap.not_grantable_reason, 'This capability cannot be delegated.'));
  end if;

  select * into v_existing
    from public.capability_grants
   where faculty_id = p_faculty_id
     and capability_code = p_capability_code
     and revoked_at is null;

  if p_enabled then
    if found then
      return jsonb_build_object('ok', true, 'changed', false, 'enabled', true);
    end if;

    insert into public.capability_grants (faculty_id, capability_code, granted_by)
    values (p_faculty_id, p_capability_code, p_actor_id);

    insert into public.audit_logs (actor_type, actor_id, action, entity_type, entity_id, before, after)
    values ('faculty', p_actor_id, 'CAPABILITY_GRANTED', 'faculty', p_faculty_id,
            jsonb_build_object('capability', p_capability_code, 'held', false),
            jsonb_build_object('capability', p_capability_code, 'held', true));
  else
    if not found then
      return jsonb_build_object('ok', true, 'changed', false, 'enabled', false);
    end if;

    -- Append-oriented: a revoke stamps the row, it never deletes it, so the history of
    -- who could do what, and when, survives.
    update public.capability_grants
       set revoked_at = now(), revoked_by = p_actor_id
     where id = v_existing.id;

    insert into public.audit_logs (actor_type, actor_id, action, entity_type, entity_id, before, after)
    values ('faculty', p_actor_id, 'CAPABILITY_REVOKED', 'faculty', p_faculty_id,
            jsonb_build_object('capability', p_capability_code, 'held', true),
            jsonb_build_object('capability', p_capability_code, 'held', false));
  end if;

  return jsonb_build_object('ok', true, 'changed', true, 'enabled', p_enabled);
end;
$$;

comment on function public.ivb_set_capability(uuid, uuid, text, boolean) is
  'The one and only way a capability changes hands. Enforces: actor is an active base-role
   admin; target is faculty and not an admin; capability exists and is_grantable; no
   self-grant. Writes the audit row in the same transaction as the grant.';

-- ---------------------------------------------------------------------------
-- Lock the new functions down like everything else.
-- ---------------------------------------------------------------------------
revoke execute on function public.ivb_resolve_session(text) from public, anon, authenticated;
revoke execute on function public.ivb_create_session(text, uuid, text, boolean, text, text, int) from public, anon, authenticated;
revoke execute on function public.ivb_promote_session(text, int) from public, anon, authenticated;
revoke execute on function public.ivb_login_rate_limited(text, text) from public, anon, authenticated;
revoke execute on function public.ivb_set_capability(uuid, uuid, text, boolean) from public, anon, authenticated;

grant execute on function public.ivb_resolve_session(text) to service_role;
grant execute on function public.ivb_create_session(text, uuid, text, boolean, text, text, int) to service_role;
grant execute on function public.ivb_promote_session(text, int) to service_role;
grant execute on function public.ivb_login_rate_limited(text, text) to service_role;
grant execute on function public.ivb_set_capability(uuid, uuid, text, boolean) to service_role;;
