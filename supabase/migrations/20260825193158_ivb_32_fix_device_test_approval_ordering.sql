-- IVB Smart Attendance — Migration 32
-- Fix the ONCE_PER_DAY case in ivb_test_device_binding().
--
-- THE ENGINE WAS RIGHT. An approval is a reset point — everything before it is forgiven,
-- because otherwise approving a request would not actually let the student in. The test
-- approved a device change and THEN inserted a sign-out timestamped five minutes earlier,
-- so the approval correctly forgave a sign-out that, in that ordering, came first.
--
-- The real sequence is: approved at some point, later signs out deliberately, then needs
-- approval again. Back-date the earlier approval so the scenario reads that way.

create or replace function public.ivb_test_device_binding()
returns table (name text, expected text, actual text, verdict text)
language plpgsql
set search_path = ''
as $$
declare
  v_admin uuid; v_teacher uuid; v_student uuid;
  v_saved jsonb; r jsonb; v_req uuid; v_count int;
begin
  insert into public.faculty (full_name, email, base_role)
  values ('Device Admin', 'zz-dev-admin@ivb.invalid', 'admin') returning id into v_admin;
  insert into public.faculty (full_name, email)
  values ('Device Teacher', 'zz-dev-teacher@ivb.invalid') returning id into v_teacher;
  insert into public.students (roll_number, full_name)
  values ('ZZTEST-DEV1', 'Device Student') returning id into v_student;

  v_saved := public.ivb_get_setting('student_relogin_policy');
  perform public.ivb_set_setting(v_admin, 'student_relogin_policy', '"DEVICE_CHANGE_ONLY"'::jsonb);

  r := public.ivb_check_student_device(v_student, '', 'test');
  name := 'a missing device fingerprint is refused, never bound as an empty string';
  expected := 'BLOCKED'; actual := r->>'decision';
  verdict := case when r->>'decision' = 'BLOCKED' then 'PASS' else 'FAIL' end;
  return next;

  r := public.ivb_check_student_device(v_student, 'fp-phone-A', 'Chrome on Android');
  select count(*) into v_count from public.student_devices
   where student_id = v_student and revoked_at is null;
  name := 'the first sign-in binds the device and lets the student in';
  expected := 'ALLOW, 1 active device';
  actual := (r->>'decision') || ', ' || v_count || ' active device';
  verdict := case when r->>'decision' = 'ALLOW' and v_count = 1 then 'PASS' else 'FAIL' end;
  return next;

  r := public.ivb_check_student_device(v_student, 'fp-phone-A', 'Chrome on Android');
  name := 'signing in again on the SAME device is free under DEVICE_CHANGE_ONLY';
  expected := 'ALLOW'; actual := r->>'decision';
  verdict := case when r->>'decision' = 'ALLOW' then 'PASS' else 'FAIL' end;
  return next;

  r := public.ivb_check_student_device(v_student, 'fp-phone-B', 'Safari on iPhone');
  v_req := (r->>'request_id')::uuid;
  name := 'a DIFFERENT device is refused and raises a request';
  expected := 'REBIND_REQUIRED, kind DEVICE_CHANGE';
  actual := (r->>'decision') || ', kind ' || coalesce(r->>'kind', 'none');
  verdict := case when r->>'decision' = 'REBIND_REQUIRED' and r->>'kind' = 'DEVICE_CHANGE'
             then 'PASS' else 'FAIL' end;
  return next;

  r := public.ivb_check_student_device(v_student, 'fp-phone-B', 'Safari on iPhone');
  select count(*) into v_count from public.device_rebind_requests
   where student_id = v_student and status = 'PENDING';
  name := '  ...and trying again reuses that request rather than queueing another';
  expected := 'same request, 1 pending';
  actual := case when (r->>'request_id')::uuid = v_req then 'same request' else 'NEW request' end
            || ', ' || v_count || ' pending';
  verdict := case when (r->>'request_id')::uuid = v_req and v_count = 1 then 'PASS' else 'FAIL' end;
  return next;

  r := public.ivb_decide_rebind(v_teacher, v_req, true, null);
  name := 'a teacher without APPROVE_DEVICE_REBIND cannot approve';
  expected := 'ok=false, FORBIDDEN';
  actual := 'ok=' || (r->>'ok') || ', ' || coalesce(r->>'error', 'none');
  verdict := case when not (r->>'ok')::boolean and r->>'error' = 'FORBIDDEN' then 'PASS' else 'FAIL' end;
  return next;

  perform public.ivb_set_capability(v_admin, v_teacher, 'APPROVE_DEVICE_REBIND', true);
  name := '  ...granting it admits them on the very next call';
  expected := 'true'; actual := public.ivb_may_approve_rebind(v_teacher)::text;
  verdict := case when public.ivb_may_approve_rebind(v_teacher) then 'PASS' else 'FAIL' end;
  return next;

  insert into public.app_sessions (token_hash, principal_type, principal_id, expires_at, authenticated_at)
  values ('zz-dev-token', 'student', v_student, now() + interval '1 hour', now());

  r := public.ivb_decide_rebind(v_teacher, v_req, true, 'New phone, verified in person');
  select count(*) into v_count from public.student_devices
   where student_id = v_student and revoked_at is null and device_fingerprint_hash = 'fp-phone-B';
  name := 'approval retires the old device, binds the new one, and ends every session';
  expected := 'ok=true, new device active, sessions revoked >= 1';
  actual := 'ok=' || (r->>'ok') || ', new device ' || v_count
            || ', sessions revoked ' || (r->>'sessions_revoked');
  verdict := case when (r->>'ok')::boolean and v_count = 1
                   and (r->>'sessions_revoked')::int >= 1 then 'PASS' else 'FAIL' end;
  return next;

  select count(*) into v_count from public.student_devices
   where student_id = v_student and revoked_at is not null;
  name := '  ...and the old device is RETIRED, not deleted — the history survives';
  expected := '1 revoked row still present'; actual := v_count || ' revoked row(s)';
  verdict := case when v_count = 1 then 'PASS' else 'FAIL' end;
  return next;

  r := public.ivb_decide_rebind(v_teacher, v_req, false, null);
  name := 'a decided request is never edited — deciding it twice is refused';
  expected := 'ok=false, ALREADY_DECIDED';
  actual := 'ok=' || (r->>'ok') || ', ' || coalesce(r->>'error', 'none');
  verdict := case when not (r->>'ok')::boolean and r->>'error' = 'ALREADY_DECIDED'
             then 'PASS' else 'FAIL' end;
  return next;

  r := public.ivb_check_student_device(v_student, 'fp-phone-B', 'Safari on iPhone');
  name := 'the student signs in on the approved device without further approval';
  expected := 'ALLOW'; actual := r->>'decision';
  verdict := case when r->>'decision' = 'ALLOW' then 'PASS' else 'FAIL' end;
  return next;

  -- ===== ONCE_PER_DAY ===================================================
  perform public.ivb_set_setting(v_admin, 'student_relogin_policy', '"ONCE_PER_DAY"'::jsonb);

  -- Put the earlier approval into the past, so what follows reads as the real sequence:
  -- approved a while ago, then later chose to sign out.
  update public.device_rebind_requests
     set decided_at = now() - interval '2 hours'
   where student_id = v_student and status = 'APPROVED';

  r := public.ivb_check_student_device(v_student, 'fp-phone-B', 'Safari on iPhone');
  name := 'ONCE_PER_DAY: with no deliberate sign-out today, signing in is still free';
  expected := 'ALLOW'; actual := r->>'decision';
  verdict := case when r->>'decision' = 'ALLOW' then 'PASS' else 'FAIL' end;
  return next;

  insert into public.app_sessions (token_hash, principal_type, principal_id, expires_at,
                                   authenticated_at, revoked_at, revoked_reason)
  values ('zz-dev-token-2', 'student', v_student, now() - interval '1 minute',
          now() - interval '3 hours', now() - interval '90 minutes', 'SUPERSEDED');

  r := public.ivb_check_student_device(v_student, 'fp-phone-B', 'Safari on iPhone');
  name := 'ONCE_PER_DAY: an expired session is not a sign-out and costs nothing';
  expected := 'ALLOW'; actual := r->>'decision';
  verdict := case when r->>'decision' = 'ALLOW' then 'PASS' else 'FAIL' end;
  return next;

  insert into public.app_sessions (token_hash, principal_type, principal_id, expires_at,
                                   authenticated_at, revoked_at, revoked_reason)
  values ('zz-dev-token-3', 'student', v_student, now() + interval '1 hour',
          now() - interval '10 minutes', now() - interval '5 minutes', 'LOGOUT');

  r := public.ivb_check_student_device(v_student, 'fp-phone-B', 'Safari on iPhone');
  v_req := (r->>'request_id')::uuid;
  name := 'ONCE_PER_DAY: after a deliberate sign-out, signing back in needs staff approval';
  expected := 'REBIND_REQUIRED, kind RELOGIN';
  actual := (r->>'decision') || ', kind ' || coalesce(r->>'kind', 'none');
  verdict := case when r->>'decision' = 'REBIND_REQUIRED' and r->>'kind' = 'RELOGIN'
             then 'PASS' else 'FAIL' end;
  return next;

  perform public.ivb_decide_rebind(v_teacher, v_req, true, 'Battery died');
  r := public.ivb_check_student_device(v_student, 'fp-phone-B', 'Safari on iPhone');
  name := '  ...and once staff approve, they are let back in';
  expected := 'ALLOW'; actual := r->>'decision';
  verdict := case when r->>'decision' = 'ALLOW' then 'PASS' else 'FAIL' end;
  return next;

  -- The approval is a reset point, but only until the NEXT deliberate sign-out.
  insert into public.app_sessions (token_hash, principal_type, principal_id, expires_at,
                                   authenticated_at, revoked_at, revoked_reason)
  values ('zz-dev-token-4', 'student', v_student, now() + interval '1 hour',
          now(), now(), 'LOGOUT');

  r := public.ivb_check_student_device(v_student, 'fp-phone-B', 'Safari on iPhone');
  name := '  ...and an approval forgives ONE sign-out, not every future one';
  expected := 'REBIND_REQUIRED';
  actual := r->>'decision';
  verdict := case when r->>'decision' = 'REBIND_REQUIRED' then 'PASS' else 'FAIL' end;
  return next;

  -- ===== Clean up =======================================================
  perform public.ivb_set_setting(v_admin, 'student_relogin_policy', v_saved);
  delete from public.app_sessions where principal_id = v_student;
  delete from public.device_rebind_requests where student_id = v_student;
  delete from public.student_devices where student_id = v_student;
  delete from public.capability_grants where faculty_id = v_teacher;
  delete from public.audit_logs where actor_id in (v_admin, v_teacher, v_student)
                                   or entity_id in (v_student, v_admin, v_teacher);
  delete from public.students where id = v_student;
  delete from public.faculty where id in (v_admin, v_teacher);
end;
$$;;
