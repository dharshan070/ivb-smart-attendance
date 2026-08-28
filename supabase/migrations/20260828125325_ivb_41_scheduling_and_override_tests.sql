-- IVB Smart Attendance — Migration 41
-- Proof for migrations 38-40: auto-start, the operational prune, and manual marks.

create or replace function public.ivb_test_scheduling_and_overrides()
returns table (name text, expected text, actual text, verdict text)
language plpgsql
set search_path = ''
as $$
declare
  v_faculty  uuid;
  v_other    uuid;
  v_student  uuid;
  v_due      uuid;
  v_early    uuid;
  v_stopped  uuid;
  v_res      jsonb;
  v_status   text;
  v_count    int;
begin
  insert into public.faculty (full_name, email, staff_code, status, base_role)
  values ('ZZ Sched Owner', 'zz-sched-owner@ivb.test', 'ZZ-SCH-1', 'active', 'faculty')
  returning id into v_faculty;

  insert into public.faculty (full_name, email, staff_code, status, base_role)
  values ('ZZ Sched Stranger', 'zz-sched-other@ivb.test', 'ZZ-SCH-2', 'active', 'faculty')
  returning id into v_other;

  insert into public.students (roll_number, full_name, status)
  values ('ZZSCHED1', 'ZZ Sched Student', 'active')
  returning id into v_student;

  -- ===== Auto-start ======================================================
  insert into public.guest_lectures (title, faculty_id, start_at, end_at, attendance_threshold, status)
  values ('ZZ due now', v_faculty, now() - interval '5 minutes', now() + interval '2 hours', 75, 'SCHEDULED')
  returning id into v_due;

  insert into public.guest_lectures (title, faculty_id, start_at, end_at, attendance_threshold, status)
  values ('ZZ not yet', v_faculty, now() + interval '2 hours', now() + interval '4 hours', 75, 'SCHEDULED')
  returning id into v_early;

  insert into public.guest_lectures (title, faculty_id, start_at, end_at, attendance_threshold, status, stopped_at)
  values ('ZZ already stopped', v_faculty, now() - interval '3 hours', now() + interval '1 hour', 75, 'SCHEDULED', now() - interval '1 hour')
  returning id into v_stopped;

  perform public.ivb_start_due_lectures();

  select status into v_status from public.guest_lectures where id = v_due;
  name := 'a scheduled lecture whose start time has passed starts itself';
  expected := 'ACTIVE'; actual := v_status;
  verdict := case when v_status = 'ACTIVE' then 'PASS' else 'FAIL' end;
  return next;

  select status into v_status from public.guest_lectures where id = v_early;
  name := '  ...and one that has not reached its start time is left alone';
  expected := 'SCHEDULED'; actual := v_status;
  verdict := case when v_status = 'SCHEDULED' then 'PASS' else 'FAIL' end;
  return next;

  select status into v_status from public.guest_lectures where id = v_stopped;
  name := '  ...and a stopped lecture is never restarted by the clock';
  expected := 'SCHEDULED'; actual := v_status;
  verdict := case when v_status = 'SCHEDULED' then 'PASS' else 'FAIL' end;
  return next;

  name := '  ...and it is recorded as done by the system, not by a person';
  expected := 'actor_type system';
  select actor_type into v_status from public.audit_logs
   where action = 'LECTURE_AUTO_STARTED' and entity_id = v_due;
  actual := 'actor_type ' || coalesce(v_status, 'MISSING');
  verdict := case when v_status = 'system' then 'PASS' else 'FAIL' end;
  return next;

  -- The auto-start must move status ONLY. Nothing about the window may shift.
  name := '  ...and it moved the status without touching the lecture window';
  expected := 'start_at and end_at unchanged';
  select count(*) into v_count from public.guest_lectures
   where id = v_due and start_at < now() and end_at > now() and stopped_at is null;
  actual := case when v_count = 1 then 'start_at and end_at unchanged' else 'WINDOW MOVED' end;
  verdict := case when v_count = 1 then 'PASS' else 'FAIL' end;
  return next;

  -- ===== Manual marks ====================================================
  v_res := public.ivb_override_attendance(v_other, v_due, v_student, 'PRESENT', 'not my lecture');
  name := 'a teacher who does not own the lecture cannot mark anybody';
  expected := 'ok=false, FORBIDDEN';
  actual := 'ok=' || (v_res->>'ok') || ', ' || coalesce(v_res->>'error', '');
  verdict := case when (v_res->>'ok') = 'false' and v_res->>'error' = 'FORBIDDEN' then 'PASS' else 'FAIL' end;
  return next;

  v_res := public.ivb_override_attendance(v_faculty, v_due, v_student, 'PRESENT', '   ');
  name := 'a mark with no reason is refused — it could not be explained later';
  expected := 'ok=false, REASON_REQUIRED';
  actual := 'ok=' || (v_res->>'ok') || ', ' || coalesce(v_res->>'error', '');
  verdict := case when v_res->>'error' = 'REASON_REQUIRED' then 'PASS' else 'FAIL' end;
  return next;

  v_res := public.ivb_override_attendance(v_faculty, v_due, v_student, 'WHATEVER', 'because');
  name := 'an invented result is refused';
  expected := 'ok=false, BAD_RESULT';
  actual := 'ok=' || (v_res->>'ok') || ', ' || coalesce(v_res->>'error', '');
  verdict := case when v_res->>'error' = 'BAD_RESULT' then 'PASS' else 'FAIL' end;
  return next;

  v_res := public.ivb_override_attendance(v_faculty, v_due, v_student, 'HALF_DAY', 'phone died after lunch');
  name := 'the owner can mark half day, with a reason';
  expected := 'ok=true';
  actual := 'ok=' || (v_res->>'ok');
  verdict := case when (v_res->>'ok') = 'true' then 'PASS' else 'FAIL' end;
  return next;

  -- Rule 10: a change of mind is a NEW ROW, and the first one survives.
  perform pg_sleep(0.01);
  perform public.ivb_override_attendance(v_faculty, v_due, v_student, 'PRESENT', 'checked the register, was there all day');

  select count(*) into v_count from public.attendance_overrides
   where guest_lecture_id = v_due and student_id = v_student;
  name := 'changing the mark writes a new row rather than editing the old one';
  expected := '2 rows'; actual := v_count::text || ' rows';
  verdict := case when v_count = 2 then 'PASS' else 'FAIL' end;
  return next;

  v_res := public.ivb_lecture_overrides(v_faculty, v_due);
  name := '  ...and the latest one is what stands';
  expected := 'PRESENT';
  actual := coalesce(v_res->'overrides'->0->>'result', 'NONE');
  verdict := case when v_res->'overrides'->0->>'result' = 'PRESENT' then 'PASS' else 'FAIL' end;
  return next;

  name := '  ...and it says it was revised, so a run of changes is visible';
  expected := '2 revisions';
  actual := coalesce(v_res->'overrides'->0->>'revisions', '0') || ' revisions';
  verdict := case when (v_res->'overrides'->0->>'revisions')::int = 2 then 'PASS' else 'FAIL' end;
  return next;

  -- THE POINT OF THE WHOLE DESIGN: the measured number is untouched.
  name := 'a manual mark changes NO measured attendance — nothing was earned by it';
  expected := '0 attendance sessions';
  select count(*) into v_count from public.attendance_sessions where guest_lecture_id = v_due;
  actual := v_count::text || ' attendance sessions';
  verdict := case when v_count = 0 then 'PASS' else 'FAIL' end;
  return next;

  v_res := public.ivb_lecture_overrides(v_other, v_due);
  name := 'a stranger cannot read the marks either';
  expected := 'ok=false';
  actual := 'ok=' || (v_res->>'ok');
  verdict := case when (v_res->>'ok') = 'false' then 'PASS' else 'FAIL' end;
  return next;

  -- ===== The prune =======================================================
  insert into public.login_attempts (identifier_hash, outcome, occurred_at)
  values ('zz-sched-old', 'INVALID', now() - interval '3 days');
  insert into public.login_attempts (identifier_hash, outcome, occurred_at)
  values ('zz-sched-new', 'INVALID', now());

  select count(*) into v_count from public.audit_logs;
  perform public.ivb_prune_operational_rows();

  name := 'the prune removes a stale login attempt';
  expected := '0 old rows';
  select count(*) into v_count from public.login_attempts where identifier_hash = 'zz-sched-old';
  actual := v_count::text || ' old rows';
  verdict := case when v_count = 0 then 'PASS' else 'FAIL' end;
  return next;

  name := '  ...and keeps one inside the window the lockout actually reads';
  expected := '1 recent row';
  select count(*) into v_count from public.login_attempts where identifier_hash = 'zz-sched-new';
  actual := v_count::text || ' recent row';
  verdict := case when v_count = 1 then 'PASS' else 'FAIL' end;
  return next;

  -- The whole reason the audit log was excluded.
  name := '  ...and never deletes an audit row, whatever its age';
  expected := 'the 3-day-old audit row survives';
  insert into public.audit_logs (actor_type, actor_id, action, entity_type, entity_id, occurred_at)
  values ('system', null, 'ZZ_ANCIENT_MARKER', null, null, now() - interval '400 days');
  perform public.ivb_prune_operational_rows();
  select count(*) into v_count from public.audit_logs where action = 'ZZ_ANCIENT_MARKER';
  actual := case when v_count = 1 then 'the 3-day-old audit row survives' else 'AUDIT ROW WAS DELETED' end;
  verdict := case when v_count = 1 then 'PASS' else 'FAIL' end;
  return next;

  -- ===== Clean up ========================================================
  delete from public.attendance_overrides where guest_lecture_id in (v_due, v_early, v_stopped);
  delete from public.audit_logs where entity_id in (v_due, v_early, v_stopped, v_student)
                                   or action = 'ZZ_ANCIENT_MARKER'
                                   or actor_id in (v_faculty, v_other);
  delete from public.login_attempts where identifier_hash in ('zz-sched-old', 'zz-sched-new');
  delete from public.guest_lectures where id in (v_due, v_early, v_stopped);
  delete from public.students where id = v_student;
  delete from public.faculty where id in (v_faculty, v_other);
end;
$$;

comment on function public.ivb_test_scheduling_and_overrides() is
  'Migrations 38-40: lectures that start themselves, marks recorded alongside the measured
   attendance rather than instead of it, and a prune that never touches the audit log.';

revoke execute on function public.ivb_test_scheduling_and_overrides() from public, anon, authenticated;
grant execute on function public.ivb_test_scheduling_and_overrides() to service_role;;
