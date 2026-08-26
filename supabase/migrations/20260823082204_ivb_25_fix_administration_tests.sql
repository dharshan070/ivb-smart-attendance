-- IVB Smart Attendance — Migration 25
-- The four failures in ivb_test_administration() were TEST bugs, not engine bugs. Both
-- refusals fired correctly every time; the test simply expected the wrong error code and,
-- in two cases, used an actor it had already demoted.
--
-- Writing the test did surface something worth recording, though, so the function now says
-- it out loud:
--
--   LAST_ADMIN is only reachable when the actor IS the target. Every caller must already be
--   an active admin, so if the target is a DIFFERENT active admin there are necessarily two
--   of them and the count can never be 1. The two guards therefore overlap almost entirely
--   — which is deliberate. They protect the same outcome from different angles, and if a
--   future path ever reached this function with a non-admin actor, LAST_ADMIN would still
--   hold the line on its own.

comment on function public.ivb_upsert_staff(uuid, uuid, text, text, text, text, text, text) is
  'Create or edit a staff account. Base-role admin only.

   TWO REFUSALS PROTECT THE SAME THING — the college being locked out of its own system,
   which has no remedy because there is deliberately no "become admin" endpoint:
     SELF_DEMOTE  you cannot remove your own admin access or deactivate yourself;
     LAST_ADMIN   the last active admin cannot be demoted or deactivated.

   LAST_ADMIN is reachable only when actor = target, since any caller is already an active
   admin and a distinct active-admin target implies two of them. The overlap is intentional
   defence in depth, not redundancy to tidy away.';

create or replace function public.ivb_test_administration()
returns table (name text, expected text, actual text, verdict text)
language plpgsql
set search_path = ''
as $$
declare
  v_admin_a uuid;
  v_admin_b uuid;
  v_teacher uuid;
  v_student uuid;
  v_parked  uuid[];
  v_res     jsonb;
  v_count   int;
  v_hash    text := 'scrypt$16384$8$1$dGVzdA$dGVzdGhhc2g';  -- a shape, never a real secret
begin
  insert into public.faculty (full_name, email, base_role)
  values ('Admin Alpha', 'zz-admin-a@ivb.invalid', 'admin') returning id into v_admin_a;
  insert into public.faculty (full_name, email, base_role)
  values ('Admin Beta', 'zz-admin-b@ivb.invalid', 'admin') returning id into v_admin_b;
  insert into public.faculty (full_name, email)
  values ('Teacher Tee', 'zz-teacher-t@ivb.invalid') returning id into v_teacher;
  insert into public.students (roll_number, full_name)
  values ('ZZTEST-ADM1', 'Admin Test Student') returning id into v_student;

  -- Park every real admin so the counts below are deterministic. Restored at the end, and
  -- rolled back automatically if anything raises.
  select coalesce(array_agg(id), '{}') into v_parked
    from public.faculty
   where base_role = 'admin' and status = 'active' and id not in (v_admin_a, v_admin_b);
  update public.faculty set status = 'inactive' where id = any (v_parked);

  -- ===== Student capabilities are separate powers ========================
  v_res := public.ivb_list_students(v_teacher, null, 50, 0);
  name := 'a teacher without MANAGE_STUDENTS cannot list students';
  expected := 'ok=false, FORBIDDEN';
  actual := 'ok=' || (v_res->>'ok') || ', ' || coalesce(v_res->>'error', 'none');
  verdict := case when not (v_res->>'ok')::boolean and v_res->>'error' = 'FORBIDDEN' then 'PASS' else 'FAIL' end;
  return next;

  perform public.ivb_set_capability(v_admin_a, v_teacher, 'MANAGE_STUDENTS', true);

  v_res := public.ivb_reset_student_pin(v_teacher, v_student, v_hash);
  name := 'MANAGE_STUDENTS does NOT carry PIN reset with it — they are different powers';
  expected := 'ok=false, FORBIDDEN';
  actual := 'ok=' || (v_res->>'ok') || ', ' || coalesce(v_res->>'error', 'none');
  verdict := case when not (v_res->>'ok')::boolean and v_res->>'error' = 'FORBIDDEN' then 'PASS' else 'FAIL' end;
  return next;

  v_res := public.ivb_list_students(v_teacher, null, 50, 0);
  name := '  ...but it does let them list and edit students';
  expected := 'ok=true, may_reset_pin=false';
  actual := 'ok=' || (v_res->>'ok') || ', may_reset_pin=' || (v_res->>'may_reset_pin');
  verdict := case when (v_res->>'ok')::boolean
                   and not (v_res->>'may_reset_pin')::boolean then 'PASS' else 'FAIL' end;
  return next;

  perform public.ivb_set_capability(v_admin_a, v_teacher, 'RESET_STUDENT_PIN', true);
  v_res := public.ivb_reset_student_pin(v_teacher, v_student, v_hash);
  select must_reset::int into v_count from public.auth_credentials
   where principal_type = 'student' and principal_id = v_student;
  name := 'granting RESET_STUDENT_PIN works, and an issued PIN must be changed on first use';
  expected := 'ok=true, must_reset=true';
  actual := 'ok=' || (v_res->>'ok') || ', must_reset=' || (v_count = 1)::text;
  verdict := case when (v_res->>'ok')::boolean and v_count = 1 then 'PASS' else 'FAIL' end;
  return next;

  -- ===== Staff administration is admin-only ==============================
  v_res := public.ivb_list_staff(v_teacher);
  name := 'a teacher cannot list staff, however many capabilities they hold';
  expected := 'ok=false, FORBIDDEN';
  actual := 'ok=' || (v_res->>'ok') || ', ' || coalesce(v_res->>'error', 'none');
  verdict := case when not (v_res->>'ok')::boolean and v_res->>'error' = 'FORBIDDEN' then 'PASS' else 'FAIL' end;
  return next;

  v_res := public.ivb_upsert_staff(v_teacher, null, 'Sneaky', 'zz-sneaky@ivb.invalid',
                                   null, null, 'admin', 'active');
  name := 'a teacher cannot create a staff account — that is how you manufacture an admin';
  expected := 'ok=false, FORBIDDEN';
  actual := 'ok=' || (v_res->>'ok') || ', ' || coalesce(v_res->>'error', 'none');
  verdict := case when not (v_res->>'ok')::boolean and v_res->>'error' = 'FORBIDDEN' then 'PASS' else 'FAIL' end;
  return next;

  -- ===== Lockout guards, with TWO admins active ==========================
  select count(*) into v_count from public.faculty where base_role = 'admin' and status = 'active';

  v_res := public.ivb_upsert_staff(v_admin_a, v_admin_a, 'Admin Alpha', 'zz-admin-a@ivb.invalid',
                                   null, null, 'faculty', 'active');
  name := 'with a colleague still in post, an admin still cannot demote THEMSELVES';
  expected := '2 active admins, ok=false, SELF_DEMOTE';
  actual := v_count || ' active admins, ok=' || (v_res->>'ok') || ', ' || coalesce(v_res->>'error', 'none');
  verdict := case when v_count = 2 and not (v_res->>'ok')::boolean
                   and v_res->>'error' = 'SELF_DEMOTE' then 'PASS' else 'FAIL' end;
  return next;

  v_res := public.ivb_upsert_staff(v_admin_a, v_admin_a, 'Admin Alpha', 'zz-admin-a@ivb.invalid',
                                   null, null, 'admin', 'inactive');
  name := 'nor deactivate themselves';
  expected := 'ok=false, SELF_DEMOTE';
  actual := 'ok=' || (v_res->>'ok') || ', ' || coalesce(v_res->>'error', 'none');
  verdict := case when not (v_res->>'ok')::boolean and v_res->>'error' = 'SELF_DEMOTE' then 'PASS' else 'FAIL' end;
  return next;

  v_res := public.ivb_upsert_staff(v_admin_a, v_admin_b, 'Admin Beta', 'zz-admin-b@ivb.invalid',
                                   null, null, 'faculty', 'active');
  name := 'but one administrator MAY demote another while a second remains';
  expected := 'ok=true';
  actual := 'ok=' || (v_res->>'ok') || ', ' || coalesce(v_res->>'error', 'none');
  verdict := case when (v_res->>'ok')::boolean then 'PASS' else 'FAIL' end;
  return next;

  -- ===== Lockout guards, with ONE admin left =============================
  select count(*) into v_count from public.faculty where base_role = 'admin' and status = 'active';

  v_res := public.ivb_upsert_staff(v_admin_a, v_admin_a, 'Admin Alpha', 'zz-admin-a@ivb.invalid',
                                   null, null, 'faculty', 'active');
  name := 'the LAST active administrator cannot be demoted — there would be no way back in';
  expected := '1 active admin, ok=false, LAST_ADMIN';
  actual := v_count || ' active admin, ok=' || (v_res->>'ok') || ', ' || coalesce(v_res->>'error', 'none');
  verdict := case when v_count = 1 and not (v_res->>'ok')::boolean
                   and v_res->>'error' = 'LAST_ADMIN' then 'PASS' else 'FAIL' end;
  return next;

  v_res := public.ivb_upsert_staff(v_admin_a, v_admin_a, 'Admin Alpha', 'zz-admin-a@ivb.invalid',
                                   null, null, 'admin', 'inactive');
  name := 'nor deactivated';
  expected := 'ok=false, LAST_ADMIN';
  actual := 'ok=' || (v_res->>'ok') || ', ' || coalesce(v_res->>'error', 'none');
  verdict := case when not (v_res->>'ok')::boolean and v_res->>'error' = 'LAST_ADMIN' then 'PASS' else 'FAIL' end;
  return next;

  select count(*) into v_count from public.faculty where base_role = 'admin' and status = 'active';
  name := 'after every refusal, an administrator is still standing';
  expected := '1 active admin';
  actual := v_count || ' active admin';
  verdict := case when v_count >= 1 then 'PASS' else 'FAIL' end;
  return next;

  -- ===== Reports and audit ===============================================
  v_res := public.ivb_attendance_report(v_teacher, null, null, null);
  name := 'a teacher without VIEW_ALL_REPORTS cannot read the report';
  expected := 'ok=false, FORBIDDEN';
  actual := 'ok=' || (v_res->>'ok') || ', ' || coalesce(v_res->>'error', 'none');
  verdict := case when not (v_res->>'ok')::boolean and v_res->>'error' = 'FORBIDDEN' then 'PASS' else 'FAIL' end;
  return next;

  v_res := public.ivb_audit_log(v_teacher, null, 50, 0);
  name := 'a teacher without VIEW_AUDIT_LOGS cannot read the audit log';
  expected := 'ok=false, FORBIDDEN';
  actual := 'ok=' || (v_res->>'ok') || ', ' || coalesce(v_res->>'error', 'none');
  verdict := case when not (v_res->>'ok')::boolean and v_res->>'error' = 'FORBIDDEN' then 'PASS' else 'FAIL' end;
  return next;

  perform public.ivb_set_capability(v_admin_a, v_teacher, 'VIEW_AUDIT_LOGS', true);
  v_res := public.ivb_audit_log(v_teacher, null, 50, 0);
  name := 'granting VIEW_AUDIT_LOGS opens it on the very next call';
  expected := 'ok=true';
  actual := 'ok=' || (v_res->>'ok');
  verdict := case when (v_res->>'ok')::boolean then 'PASS' else 'FAIL' end;
  return next;

  select count(*) into v_count
    from public.audit_logs
   where action = 'STUDENT_PIN_RESET' and entity_id = v_student
     and after::text not ilike '%"pin"%';
  name := 'the PIN reset is in the audit log — and the PIN itself is not';
  expected := '1 entry, no PIN in it';
  actual := v_count || ' entry(ies)';
  verdict := case when v_count = 1 then 'PASS' else 'FAIL' end;
  return next;

  -- ===== Clean up ========================================================
  delete from public.audit_logs
   where actor_id in (v_admin_a, v_admin_b, v_teacher, v_student)
      or entity_id in (v_admin_a, v_admin_b, v_teacher, v_student);
  delete from public.capability_grants where faculty_id = v_teacher;
  delete from public.auth_credentials where principal_type = 'student' and principal_id = v_student;
  delete from public.students where id = v_student;
  delete from public.faculty where id in (v_admin_a, v_admin_b, v_teacher);
  update public.faculty set status = 'active' where id = any (v_parked);
end;
$$;;
