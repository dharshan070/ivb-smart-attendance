-- IVB Smart Attendance — Migration 24
-- The administration guards, executable.
--
-- The ones that matter most are the refusals: a system that lets an administrator lock
-- everybody out, including themselves, has no way back — there is deliberately no
-- "become admin" endpoint to rescue it with.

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
  v_res     jsonb;
  v_count   int;
  v_hash    text := 'scrypt$16384$8$1$dGVzdA$dGVzdGhhc2g';  -- a shape, never a real secret
begin
  insert into public.faculty (full_name, email, base_role)
  values ('Admin Alpha', 'zz-admin-a@ivb.invalid', 'admin') returning id into v_admin_a;
  insert into public.faculty (full_name, email)
  values ('Teacher Tee', 'zz-teacher-t@ivb.invalid') returning id into v_teacher;
  insert into public.students (roll_number, full_name)
  values ('ZZTEST-ADM1', 'Admin Test Student') returning id into v_student;

  -- ===== Students =======================================================
  name := 'a teacher without MANAGE_STUDENTS cannot list students';
  v_res := public.ivb_list_students(v_teacher, null, 50, 0);
  expected := 'ok=false, FORBIDDEN';
  actual := 'ok=' || (v_res->>'ok') || ', ' || coalesce(v_res->>'error', 'none');
  verdict := case when not (v_res->>'ok')::boolean and v_res->>'error' = 'FORBIDDEN' then 'PASS' else 'FAIL' end;
  return next;

  name := 'a teacher without RESET_STUDENT_PIN cannot reset one';
  v_res := public.ivb_reset_student_pin(v_teacher, v_student, v_hash);
  expected := 'ok=false, FORBIDDEN';
  actual := 'ok=' || (v_res->>'ok') || ', ' || coalesce(v_res->>'error', 'none');
  verdict := case when not (v_res->>'ok')::boolean and v_res->>'error' = 'FORBIDDEN' then 'PASS' else 'FAIL' end;
  return next;

  -- MANAGE_STUDENTS alone must NOT carry the PIN reset. They are separate on purpose:
  -- editing a surname and being able to sign in as that student are different powers.
  perform public.ivb_set_capability(v_admin_a, v_teacher, 'MANAGE_STUDENTS', true);
  name := 'MANAGE_STUDENTS does not carry PIN reset with it';
  v_res := public.ivb_reset_student_pin(v_teacher, v_student, v_hash);
  expected := 'ok=false, FORBIDDEN';
  actual := 'ok=' || (v_res->>'ok') || ', ' || coalesce(v_res->>'error', 'none');
  verdict := case when not (v_res->>'ok')::boolean and v_res->>'error' = 'FORBIDDEN' then 'PASS' else 'FAIL' end;
  return next;

  name := '  ...but it does let them list and edit students';
  v_res := public.ivb_list_students(v_teacher, null, 50, 0);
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

  -- ===== Staff ==========================================================
  name := 'a teacher cannot list staff, however many capabilities they hold';
  v_res := public.ivb_list_staff(v_teacher);
  expected := 'ok=false, FORBIDDEN';
  actual := 'ok=' || (v_res->>'ok') || ', ' || coalesce(v_res->>'error', 'none');
  verdict := case when not (v_res->>'ok')::boolean and v_res->>'error' = 'FORBIDDEN' then 'PASS' else 'FAIL' end;
  return next;

  name := 'a teacher cannot create a staff account — that is how you manufacture an admin';
  v_res := public.ivb_upsert_staff(v_teacher, null, 'Sneaky', 'zz-sneaky@ivb.invalid', null, null, 'admin', 'active');
  expected := 'ok=false, FORBIDDEN';
  actual := 'ok=' || (v_res->>'ok') || ', ' || coalesce(v_res->>'error', 'none');
  verdict := case when not (v_res->>'ok')::boolean and v_res->>'error' = 'FORBIDDEN' then 'PASS' else 'FAIL' end;
  return next;

  -- ===== The lockout guards =============================================
  -- At this point Admin Alpha may be the only active admin in the database, or there may be
  -- others from the seed. Force the situation deterministically by counting.
  select count(*) into v_count from public.faculty where base_role = 'admin' and status = 'active';

  name := 'an administrator cannot remove their own administrator access';
  v_res := public.ivb_upsert_staff(v_admin_a, v_admin_a, 'Admin Alpha', 'zz-admin-a@ivb.invalid',
                                   null, null, 'faculty', 'active');
  expected := 'ok=false, SELF_DEMOTE';
  actual := 'ok=' || (v_res->>'ok') || ', ' || coalesce(v_res->>'error', 'none');
  verdict := case when not (v_res->>'ok')::boolean and v_res->>'error' = 'SELF_DEMOTE' then 'PASS' else 'FAIL' end;
  return next;

  name := 'nor deactivate themselves';
  v_res := public.ivb_upsert_staff(v_admin_a, v_admin_a, 'Admin Alpha', 'zz-admin-a@ivb.invalid',
                                   null, null, 'admin', 'inactive');
  expected := 'ok=false, SELF_DEMOTE';
  actual := 'ok=' || (v_res->>'ok') || ', ' || coalesce(v_res->>'error', 'none');
  verdict := case when not (v_res->>'ok')::boolean and v_res->>'error' = 'SELF_DEMOTE' then 'PASS' else 'FAIL' end;
  return next;

  -- Now the LAST-admin guard, which is different: A demoting B when B is the only one left.
  -- Park every other active admin so Admin Beta is provably the last.
  insert into public.faculty (full_name, email, base_role)
  values ('Admin Beta', 'zz-admin-b@ivb.invalid', 'admin') returning id into v_admin_b;

  update public.faculty set status = 'inactive'
   where base_role = 'admin' and status = 'active' and id not in (v_admin_a, v_admin_b);

  -- Two active admins: demoting one is allowed.
  v_res := public.ivb_upsert_staff(v_admin_a, v_admin_b, 'Admin Beta', 'zz-admin-b@ivb.invalid',
                                   null, null, 'faculty', 'active');
  name := 'with two administrators, one may be demoted';
  expected := 'ok=true';
  actual := 'ok=' || (v_res->>'ok') || ', ' || coalesce(v_res->>'error', 'none');
  verdict := case when (v_res->>'ok')::boolean then 'PASS' else 'FAIL' end;
  return next;

  -- Now Admin Alpha is the only one. Have Beta (now a teacher) try nothing; instead promote
  -- Beta back and demote Alpha via Beta, so the LAST_ADMIN branch is reached without
  -- tripping SELF_DEMOTE.
  perform public.ivb_upsert_staff(v_admin_a, v_admin_b, 'Admin Beta', 'zz-admin-b@ivb.invalid',
                                  null, null, 'admin', 'active');
  perform public.ivb_upsert_staff(v_admin_b, v_admin_a, 'Admin Alpha', 'zz-admin-a@ivb.invalid',
                                  null, null, 'faculty', 'active');

  select count(*) into v_count from public.faculty where base_role = 'admin' and status = 'active';
  v_res := public.ivb_upsert_staff(v_admin_a, v_admin_b, 'Admin Beta', 'zz-admin-b@ivb.invalid',
                                   null, null, 'faculty', 'active');

  name := 'the LAST active administrator cannot be demoted — there is no way back in';
  expected := '1 active admin, ok=false, LAST_ADMIN';
  actual := v_count || ' active admin, ok=' || (v_res->>'ok') || ', ' || coalesce(v_res->>'error', 'none');
  verdict := case when v_count = 1
                   and not (v_res->>'ok')::boolean
                   and v_res->>'error' = 'LAST_ADMIN' then 'PASS' else 'FAIL' end;
  return next;

  v_res := public.ivb_upsert_staff(v_admin_a, v_admin_b, 'Admin Beta', 'zz-admin-b@ivb.invalid',
                                   null, null, 'admin', 'inactive');
  name := 'nor deactivated';
  expected := 'ok=false, LAST_ADMIN';
  actual := 'ok=' || (v_res->>'ok') || ', ' || coalesce(v_res->>'error', 'none');
  verdict := case when not (v_res->>'ok')::boolean and v_res->>'error' = 'LAST_ADMIN' then 'PASS' else 'FAIL' end;
  return next;

  -- ===== Reports and audit ==============================================
  name := 'a teacher without VIEW_ALL_REPORTS cannot read the report';
  v_res := public.ivb_attendance_report(v_teacher, null, null, null);
  expected := 'ok=false, FORBIDDEN';
  actual := 'ok=' || (v_res->>'ok') || ', ' || coalesce(v_res->>'error', 'none');
  verdict := case when not (v_res->>'ok')::boolean and v_res->>'error' = 'FORBIDDEN' then 'PASS' else 'FAIL' end;
  return next;

  name := 'a teacher without VIEW_AUDIT_LOGS cannot read the audit log';
  v_res := public.ivb_audit_log(v_teacher, null, 50, 0);
  expected := 'ok=false, FORBIDDEN';
  actual := 'ok=' || (v_res->>'ok') || ', ' || coalesce(v_res->>'error', 'none');
  verdict := case when not (v_res->>'ok')::boolean and v_res->>'error' = 'FORBIDDEN' then 'PASS' else 'FAIL' end;
  return next;

  perform public.ivb_set_capability(v_admin_b, v_teacher, 'VIEW_AUDIT_LOGS', true);
  v_res := public.ivb_audit_log(v_teacher, null, 50, 0);
  name := 'granting VIEW_AUDIT_LOGS opens it on the very next call';
  expected := 'ok=true';
  actual := 'ok=' || (v_res->>'ok');
  verdict := case when (v_res->>'ok')::boolean then 'PASS' else 'FAIL' end;
  return next;

  name := 'the PIN reset is recorded in the audit log, without the PIN itself';
  select count(*) into v_count
    from public.audit_logs
   where action = 'STUDENT_PIN_RESET' and entity_id = v_student
     and after::text not like '%pin%';
  expected := '1 entry, no PIN in it';
  actual := v_count || ' entry(ies)';
  verdict := case when v_count = 1 then 'PASS' else 'FAIL' end;
  return next;

  -- ===== Clean up =======================================================
  delete from public.audit_logs
   where actor_id in (v_admin_a, v_admin_b, v_teacher, v_student)
      or entity_id in (v_admin_a, v_admin_b, v_teacher, v_student);
  delete from public.capability_grants where faculty_id = v_teacher;
  delete from public.auth_credentials where principal_type = 'student' and principal_id = v_student;
  delete from public.students where id = v_student;
  delete from public.faculty where id in (v_admin_a, v_admin_b, v_teacher);
  -- Restore any admin this test parked.
  update public.faculty set status = 'active'
   where base_role = 'admin' and status = 'inactive'
     and email not like 'zz-%@ivb.invalid';
end;
$$;

comment on function public.ivb_test_administration() is
  'Capability separation for student and staff administration, and the two refusals that
   stop the college locking itself out of its own system.';

revoke execute on function public.ivb_test_administration() from public, anon, authenticated;
grant execute on function public.ivb_test_administration() to service_role;;
