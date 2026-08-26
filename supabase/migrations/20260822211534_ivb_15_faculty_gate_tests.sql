-- IVB Smart Attendance — Migration 15
-- The Phase 5 gate, executable:
--   * a faculty member cannot see or touch another faculty member's lecture
--   * stopping early moves effective_end and the denominator shrinks with it
--
-- Self-cleaning, like the other harnesses.

create or replace function public.ivb_test_faculty_control()
returns table (name text, expected text, actual text, verdict text)
language plpgsql
set search_path = ''
as $$
declare
  v_admin    uuid;
  v_owner    uuid;   -- owns the lecture
  v_other    uuid;   -- does not
  v_student  uuid;
  v_lecture  uuid;
  v_past     uuid;
  v_session  uuid;
  v_result   jsonb;
  v_payload  jsonb;
  v_end      timestamptz;
begin
  insert into public.faculty (full_name, email, base_role)
  values ('Gate Admin', 'zz-gate-admin@ivb.invalid', 'admin') returning id into v_admin;
  insert into public.faculty (full_name, email)
  values ('Gate Owner', 'zz-gate-owner@ivb.invalid') returning id into v_owner;
  insert into public.faculty (full_name, email)
  values ('Gate Other', 'zz-gate-other@ivb.invalid') returning id into v_other;
  insert into public.students (roll_number, full_name)
  values ('ZZTEST-GATE1', 'Gate Student') returning id into v_student;

  -- A four-hour lecture running right now. countable_total = 14400s.
  insert into public.guest_lectures (title, faculty_id, start_at, end_at, attendance_threshold, status)
  values ('Gate lecture', v_owner, now() - interval '2 hours', now() + interval '2 hours', 75, 'ACTIVE')
  returning id into v_lecture;

  -- ===== Ownership ======================================================
  name := 'the owner may manage their own lecture';
  expected := 'true';
  actual := public.ivb_may_manage_lecture(v_owner, v_lecture)::text;
  verdict := case when public.ivb_may_manage_lecture(v_owner, v_lecture) then 'PASS' else 'FAIL' end;
  return next;

  name := 'another faculty member may NOT manage it';
  expected := 'false';
  actual := public.ivb_may_manage_lecture(v_other, v_lecture)::text;
  verdict := case when not public.ivb_may_manage_lecture(v_other, v_lecture) then 'PASS' else 'FAIL' end;
  return next;

  v_result := public.ivb_stop_lecture(v_other, v_lecture);
  name := 'and their attempt to STOP it is refused';
  expected := 'ok=false, FORBIDDEN';
  actual := 'ok=' || (v_result->>'ok') || ', ' || coalesce(v_result->>'error', 'none');
  verdict := case when not (v_result->>'ok')::boolean and v_result->>'error' = 'FORBIDDEN'
             then 'PASS' else 'FAIL' end;
  return next;

  v_result := public.ivb_start_lecture(v_other, v_lecture);
  name := 'and their attempt to START it is refused';
  expected := 'ok=false, FORBIDDEN';
  actual := 'ok=' || (v_result->>'ok') || ', ' || coalesce(v_result->>'error', 'none');
  verdict := case when not (v_result->>'ok')::boolean and v_result->>'error' = 'FORBIDDEN'
             then 'PASS' else 'FAIL' end;
  return next;

  v_result := public.ivb_lecture_register(v_other, v_lecture);
  name := 'and they cannot even READ the register';
  expected := 'ok=false, FORBIDDEN';
  actual := 'ok=' || (v_result->>'ok') || ', ' || coalesce(v_result->>'error', 'none');
  verdict := case when not (v_result->>'ok')::boolean and v_result->>'error' = 'FORBIDDEN'
             then 'PASS' else 'FAIL' end;
  return next;

  name := 'a base-role admin may manage anyone''s lecture';
  expected := 'true';
  actual := public.ivb_may_manage_lecture(v_admin, v_lecture)::text;
  verdict := case when public.ivb_may_manage_lecture(v_admin, v_lecture) then 'PASS' else 'FAIL' end;
  return next;

  -- ===== A grant opens the door, a revoke closes it immediately ==========
  perform public.ivb_set_capability(v_admin, v_other, 'MANAGE_ALL_LECTURES', true);
  name := 'granting MANAGE_ALL_LECTURES lets them in on the very next call';
  expected := 'true';
  actual := public.ivb_may_manage_lecture(v_other, v_lecture)::text;
  verdict := case when public.ivb_may_manage_lecture(v_other, v_lecture) then 'PASS' else 'FAIL' end;
  return next;

  perform public.ivb_set_capability(v_admin, v_other, 'MANAGE_ALL_LECTURES', false);
  name := 'revoking it locks them out on the very next call — no re-login, no expiry wait';
  expected := 'false';
  actual := public.ivb_may_manage_lecture(v_other, v_lecture)::text;
  verdict := case when not public.ivb_may_manage_lecture(v_other, v_lecture) then 'PASS' else 'FAIL' end;
  return next;

  -- ===== Stopping early moves the denominator ===========================
  -- The student has been present for the first two hours and is still counting.
  insert into public.attendance_sessions (guest_lecture_id, student_id, status)
  values (v_lecture, v_student, 'COUNTING') returning id into v_session;

  insert into public.attendance_intervals (attendance_session_id, start_time, last_heartbeat_at,
                                           verification_method, verification_status)
  values (v_session, now() - interval '2 hours', now(), 'SESSION', 'PASS');

  v_payload := public.ivb_attendance_payload(v_session);
  name := 'before stopping: 2h of 4h is 50% — ABSENT at a 75% threshold';
  expected := 'total 14400s, verified 7200s, 50.00%, ABSENT';
  actual := 'total ' || (v_payload->>'countable_total_seconds') || 's, verified '
            || (v_payload->>'verified_seconds') || 's, ' || (v_payload->>'percentage') || '%, '
            || (v_payload->>'result');
  verdict := case when (v_payload->>'countable_total_seconds')::int = 14400
                   and (v_payload->>'verified_seconds')::int = 7200
                   and (v_payload->>'percentage')::numeric = 50.00
                   and v_payload->>'result' = 'ABSENT' then 'PASS' else 'FAIL' end;
  return next;

  v_result := public.ivb_stop_lecture(v_owner, v_lecture);
  v_payload := public.ivb_attendance_payload(v_session);
  name := 'faculty stops now — the denominator shrinks and the SAME student is PRESENT';
  expected := 'total 7200s, verified 7200s, 100.00%, PRESENT, final';
  actual := 'total ' || (v_payload->>'countable_total_seconds') || 's, verified '
            || (v_payload->>'verified_seconds') || 's, ' || (v_payload->>'percentage') || '%, '
            || (v_payload->>'result') || ', final=' || (v_payload->>'is_final');
  verdict := case when (v_payload->>'countable_total_seconds')::int = 7200
                   and (v_payload->>'verified_seconds')::int = 7200
                   and (v_payload->>'percentage')::numeric = 100.00
                   and v_payload->>'result' = 'PRESENT'
                   and (v_payload->>'is_final')::boolean then 'PASS' else 'FAIL' end;
  return next;

  name := 'the open interval was closed by the stop, not left dangling';
  expected := 'interval_open=false, status COMPLETED_PRESENT';
  actual := 'interval_open=' || (v_payload->>'interval_open') || ', status ' || (v_payload->>'status');
  verdict := case when not (v_payload->>'interval_open')::boolean
                   and v_payload->>'status' = 'COMPLETED_PRESENT' then 'PASS' else 'FAIL' end;
  return next;

  v_result := public.ivb_stop_lecture(v_owner, v_lecture);
  name := 'stopping twice is refused — finalised attendance is not re-finalised';
  expected := 'ok=false, ALREADY_STOPPED';
  actual := 'ok=' || (v_result->>'ok') || ', ' || coalesce(v_result->>'error', 'none');
  verdict := case when not (v_result->>'ok')::boolean and v_result->>'error' = 'ALREADY_STOPPED'
             then 'PASS' else 'FAIL' end;
  return next;

  -- ===== A LATE stop must not inflate the denominator ====================
  insert into public.guest_lectures (title, faculty_id, start_at, end_at, attendance_threshold, status)
  values ('Gate lecture (already over)', v_owner,
          now() - interval '4 hours', now() - interval '1 hour', 75, 'COMPLETED')
  returning id into v_past;

  select end_at into v_end from public.guest_lectures where id = v_past;
  v_result := public.ivb_stop_lecture(v_owner, v_past);

  name := 'stopping a lecture whose window already closed clamps to end_at, never to now()';
  expected := 'stopped_at = end_at (not later)';
  actual := 'stopped_at is '
            || round(extract(epoch from ((v_result->>'stopped_at')::timestamptz - v_end)))::text
            || 's from end_at';
  verdict := case when (v_result->>'ok')::boolean
                   and (v_result->>'stopped_at')::timestamptz = v_end then 'PASS' else 'FAIL' end;
  return next;

  -- ===== Clean up ========================================================
  delete from public.verification_events where attendance_session_id in
    (select id from public.attendance_sessions where guest_lecture_id in (v_lecture, v_past));
  delete from public.attendance_intervals where attendance_session_id in
    (select id from public.attendance_sessions where guest_lecture_id in (v_lecture, v_past));
  delete from public.attendance_sessions where guest_lecture_id in (v_lecture, v_past);
  delete from public.guest_lectures where id in (v_lecture, v_past);
  delete from public.audit_logs where actor_id in (v_admin, v_owner, v_other)
                                   or entity_id in (v_admin, v_owner, v_other, v_lecture, v_past);
  delete from public.capability_grants where faculty_id = v_other;
  delete from public.students where id = v_student;
  delete from public.faculty where id in (v_admin, v_owner, v_other);
end;
$$;

comment on function public.ivb_test_faculty_control() is
  'The Phase 5 gate: lecture ownership, capability-driven access that changes on the very
   next call, and the denominator shrinking correctly when a lecture is stopped early.';

revoke execute on function public.ivb_test_faculty_control() from public, anon, authenticated;
grant execute on function public.ivb_test_faculty_control() to service_role;;
