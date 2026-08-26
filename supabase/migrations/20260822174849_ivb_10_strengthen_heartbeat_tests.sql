-- IVB Smart Attendance — Migration 10
-- Strengthen Part B of the test harness.
--
-- TWO PROBLEMS WITH THE PREVIOUS VERSION, both in the TEST, not the engine:
--
-- 1. Postgres `now()` is the TRANSACTION timestamp, so every now() inside one call to this
--    function is the same instant. Three intervals therefore all had identical start_time,
--    and `order by start_time desc limit 1` picked an arbitrary one — which is why the
--    punch-out assertion read back some other interval's closed_reason. Fixed by capturing
--    the interval id before acting on it.
--
-- 2. Because every interval was zero-length, Part B could only assert WHICH interval opened
--    and closed, never HOW MUCH time was kept or lost. Fixed by back-dating start_time as
--    well as last_heartbeat_at, so the assertions are now numeric: the 300s gap must cost
--    exactly 300 seconds and not one second more.
--
-- That `now()` is transaction-stable is correct for production, where every punch-in,
-- heartbeat and punch-out is its own transaction. It is only a constraint on this harness.

create or replace function public.ivb_test_heartbeat_protocol()
returns table (name text, expected text, actual text, verdict text)
language plpgsql
set search_path = ''
as $$
declare
  v_faculty  uuid;
  v_student  uuid;
  v_live     uuid;
  v_session  uuid;
  v_payload  jsonb;
  v_a        uuid;   -- first interval
  v_b        uuid;   -- interval opened by the split
  v_c        uuid;   -- interval opened on restore
  v_count    int;
  v_reason   text;
  v_end      timestamptz;
  v_verified int;
begin
  insert into public.faculty (full_name, email) values ('HB Harness', 'zz-hb-harness@ivb.invalid')
  returning id into v_faculty;
  insert into public.students (roll_number, full_name) values ('ZZTEST-HB01', 'HB Student')
  returning id into v_student;

  -- A four-hour lecture running right now, no lunch. countable_total = 14400s.
  insert into public.guest_lectures (title, faculty_id, start_at, end_at, attendance_threshold, status)
  values ('Heartbeat harness', v_faculty, now() - interval '2 hours', now() + interval '2 hours', 75, 'ACTIVE')
  returning id into v_live;

  -- ---- punch-in ---------------------------------------------------------
  v_payload := public.ivb_punch_in(v_student, v_live, 'SESSION', null, null);
  select id into v_session from public.attendance_sessions where guest_lecture_id = v_live and student_id = v_student;
  select id into v_a from public.attendance_intervals where attendance_session_id = v_session and end_time is null;

  name := 'punch-in opens exactly one interval and does not mark the student present';
  expected := 'ok=true, status=COUNTING, result=ABSENT';
  actual := 'ok=' || (v_payload->>'ok') || ', status=' || (v_payload->'payload'->>'status')
            || ', result=' || (v_payload->'payload'->>'result');
  verdict := case when (v_payload->>'ok')::boolean
                   and v_payload->'payload'->>'status' = 'COUNTING'
                   and v_payload->'payload'->>'result' = 'ABSENT' then 'PASS' else 'FAIL' end;
  return next;

  -- ---- duplicate punch-in ----------------------------------------------
  v_payload := public.ivb_punch_in(v_student, v_live, 'SESSION', null, null);
  select count(*) into v_count from public.attendance_intervals
   where attendance_session_id = v_session and end_time is null;
  name := 'duplicate punch-in is refused (409) and leaves exactly one open interval';
  expected := 'ok=false, ALREADY_OPEN, 1 open';
  actual := 'ok=' || (v_payload->>'ok') || ', ' || coalesce(v_payload->>'error', 'none') || ', ' || v_count || ' open';
  verdict := case when not (v_payload->>'ok')::boolean and v_payload->>'error' = 'ALREADY_OPEN' and v_count = 1
             then 'PASS' else 'FAIL' end;
  return next;

  -- ---- gap inside the grace window --------------------------------------
  -- One hour of presence, with the last beat 70s ago (grace is 90s).
  update public.attendance_intervals
     set start_time = now() - interval '60 minutes', last_heartbeat_at = now() - interval '70 seconds'
   where id = v_a;

  v_payload := public.ivb_heartbeat(v_student, v_live, 'PASS', 'SESSION', null, null, null, null);
  select count(*) into v_count from public.attendance_intervals where id = v_a and end_time is null;
  v_verified := (v_payload->'payload'->>'verified_seconds')::int;

  name := 'a 70s gap (grace 90s) continues the SAME interval and loses nothing';
  expected := 'same interval open, verified 3600s';
  actual := case when v_count = 1 then 'same interval open' else 'interval was replaced' end
            || ', verified ' || v_verified || 's';
  verdict := case when v_count = 1 and v_verified = 3600 then 'PASS' else 'FAIL' end;
  return next;

  -- ---- gap beyond the grace window --------------------------------------
  -- Same hour of presence, but the last beat was 300s ago.
  update public.attendance_intervals
     set start_time = now() - interval '60 minutes', last_heartbeat_at = now() - interval '300 seconds'
   where id = v_a;

  v_payload := public.ivb_heartbeat(v_student, v_live, 'PASS', 'SESSION', null, null, null, null);
  select closed_reason, end_time into v_reason, v_end from public.attendance_intervals where id = v_a;
  select id into v_b from public.attendance_intervals
   where attendance_session_id = v_session and end_time is null;
  v_verified := (v_payload->'payload'->>'verified_seconds')::int;

  name := 'a 300s gap splits: old closes AT last_heartbeat_at, new opens at now, exactly 5 min lost';
  expected := 'HEARTBEAT_TIMEOUT, closed at now-300s, new interval, verified 3300s';
  actual := coalesce(v_reason, 'still open')
            || ', closed at now' || round(extract(epoch from (v_end - now())))::text || 's'
            || ', new interval=' || (v_b is distinct from v_a)::text
            || ', verified ' || v_verified || 's';
  verdict := case when v_reason = 'HEARTBEAT_TIMEOUT'
                   and round(extract(epoch from (v_end - now()))) = -300
                   and v_b is distinct from v_a
                   and v_verified = 3300 then 'PASS' else 'FAIL' end;
  return next;

  -- ---- verification lost -------------------------------------------------
  -- The new interval has been running 200s, last confirmed 30s ago.
  update public.attendance_intervals
     set start_time = now() - interval '200 seconds', last_heartbeat_at = now() - interval '30 seconds'
   where id = v_b;

  v_payload := public.ivb_heartbeat(v_student, v_live, 'FAIL', 'NETWORK', 'NETWORK_NOT_CAMPUS', null, null, null);
  select closed_reason into v_reason from public.attendance_intervals where id = v_b;
  v_verified := (v_payload->'payload'->>'verified_seconds')::int;

  name := 'verification loss closes at last_heartbeat_at, pauses, and keeps every earned second';
  expected := 'VERIFICATION_LOST, PAUSED, NETWORK_NOT_CAMPUS, verified 3470s (3300 + 170)';
  actual := coalesce(v_reason, 'still open') || ', ' || (v_payload->'payload'->>'status')
            || ', ' || coalesce(v_payload->'payload'->>'pause_reason', 'none')
            || ', verified ' || v_verified || 's';
  verdict := case when v_reason = 'VERIFICATION_LOST'
                   and v_payload->'payload'->>'status' = 'PAUSED'
                   and v_payload->'payload'->>'pause_reason' = 'NETWORK_NOT_CAMPUS'
                   and v_verified = 3470 then 'PASS' else 'FAIL' end;
  return next;

  -- ---- verification restored --------------------------------------------
  v_payload := public.ivb_heartbeat(v_student, v_live, 'PASS', 'SESSION', null, null, null, null);
  select id into v_c from public.attendance_intervals
   where attendance_session_id = v_session and end_time is null;
  v_verified := (v_payload->'payload'->>'verified_seconds')::int;

  name := 'verification restored opens a NEW interval; earlier time is untouched';
  expected := 'COUNTING, third interval open, verified still 3470s';
  actual := (v_payload->'payload'->>'status') || ', new interval=' || (v_c is distinct from v_b)::text
            || ', verified ' || v_verified || 's';
  verdict := case when v_payload->'payload'->>'status' = 'COUNTING'
                   and v_c is distinct from v_b
                   and v_verified = 3470 then 'PASS' else 'FAIL' end;
  return next;

  -- ---- punch-out ---------------------------------------------------------
  -- Capture the id FIRST: three intervals share a start_time in this single transaction,
  -- so "the most recent one" is not a well-defined query here.
  v_payload := public.ivb_punch_out(v_student, v_live);
  select closed_reason into v_reason from public.attendance_intervals where id = v_c;
  v_verified := (v_payload->'payload'->>'verified_seconds')::int;

  name := 'punch-out closes at now() — the request itself is the proof — and changes no total';
  expected := 'PUNCH_OUT, nothing open, verified still 3470s';
  actual := coalesce(v_reason, 'still open')
            || ', interval_open=' || (v_payload->'payload'->>'interval_open')
            || ', verified ' || v_verified || 's';
  verdict := case when v_reason = 'PUNCH_OUT'
                   and not (v_payload->'payload'->>'interval_open')::boolean
                   and v_verified = 3470 then 'PASS' else 'FAIL' end;
  return next;

  -- ---- percentage is derived, and punching in never makes anyone present --
  name := 'the percentage is derived from the data, not stored by anyone';
  expected := '3470 of 14400 countable = 24.10%, ABSENT at a 75% threshold';
  actual := (v_payload->'payload'->>'percentage') || '%, ' || (v_payload->'payload'->>'result');
  verdict := case when (v_payload->'payload'->>'percentage')::numeric = 24.10
                   and v_payload->'payload'->>'result' = 'ABSENT' then 'PASS' else 'FAIL' end;
  return next;

  -- ---- lunch --------------------------------------------------------------
  update public.guest_lectures
     set lunch_start_at = now() - interval '10 minutes', lunch_end_at = now() + interval '50 minutes'
   where id = v_live;

  v_payload := public.ivb_heartbeat(v_student, v_live, 'PASS', 'SESSION', null, null, null, null);
  name := 'inside lunch the state is LUNCH_BREAK and no interval is opened';
  expected := 'LUNCH_BREAK, interval_open=false';
  actual := (v_payload->'payload'->>'status') || ', interval_open=' || (v_payload->'payload'->>'interval_open');
  verdict := case when v_payload->'payload'->>'status' = 'LUNCH_BREAK'
                   and not (v_payload->'payload'->>'interval_open')::boolean then 'PASS' else 'FAIL' end;
  return next;

  v_payload := public.ivb_heartbeat(v_student, v_live, 'FAIL', 'NETWORK', 'NETWORK_NOT_CAMPUS', null, null, null);
  name := 'a verification failure during lunch does not penalise the student';
  expected := 'LUNCH_BREAK, not PAUSED';
  actual := (v_payload->'payload'->>'status');
  verdict := case when v_payload->'payload'->>'status' = 'LUNCH_BREAK' then 'PASS' else 'FAIL' end;
  return next;

  -- ---- the database, not the code, enforces one open interval -------------
  begin
    insert into public.attendance_intervals (attendance_session_id, start_time, last_heartbeat_at, verification_method, verification_status)
    values (v_session, now(), now(), 'SESSION', 'PASS');
    insert into public.attendance_intervals (attendance_session_id, start_time, last_heartbeat_at, verification_method, verification_status)
    values (v_session, now(), now(), 'SESSION', 'PASS');
    name := 'two concurrent open intervals are impossible';
    expected := 'unique_violation';
    actual := 'both inserts succeeded';
    verdict := 'FAIL';
  exception when unique_violation then
    name := 'two concurrent open intervals are impossible (partial unique index, not app code)';
    expected := 'unique_violation';
    actual := 'unique_violation raised by the index';
    verdict := 'PASS';
  end;
  return next;

  -- ---- clean up -----------------------------------------------------------
  delete from public.verification_events where attendance_session_id = v_session;
  delete from public.attendance_intervals where attendance_session_id = v_session;
  delete from public.attendance_sessions where id = v_session;
  delete from public.guest_lectures where id = v_live;
  delete from public.students where id = v_student;
  delete from public.faculty where id = v_faculty;
end;
$$;

comment on function public.ivb_test_heartbeat_protocol() is
  'The heartbeat protocol, asserted numerically: a gap inside grace costs nothing, a gap
   beyond grace costs exactly the gap, and no earlier second is ever touched. Self-cleaning.';

revoke execute on function public.ivb_test_heartbeat_protocol() from public, anon, authenticated;
grant execute on function public.ivb_test_heartbeat_protocol() to service_role;

-- Part B now lives in its own function; trim the original back to the attendance math so
-- the two suites do not drift apart or duplicate fixtures.
create or replace function public.ivb_test_attendance()
returns table (name text, expected text, actual text, verdict text)
language plpgsql
set search_path = ''
as $$
declare
  v_faculty uuid; v_student uuid; v_lecture uuid; v_session uuid;
  v_payload jsonb; v_before jsonb; v_after jsonb; v_id_a uuid;
  d_start timestamptz := '2026-09-01 10:00:00+05:30';
  d_end   timestamptz := '2026-09-01 17:00:00+05:30';
  d_ls    timestamptz := '2026-09-01 13:00:00+05:30';
  d_le    timestamptz := '2026-09-01 14:00:00+05:30';
begin
  insert into public.faculty (full_name, email) values ('Math Harness', 'zz-math-harness@ivb.invalid')
  returning id into v_faculty;
  insert into public.students (roll_number, full_name) values ('ZZTEST-0001', 'Test Student')
  returning id into v_student;
  insert into public.guest_lectures (title, faculty_id, start_at, end_at, lunch_start_at, lunch_end_at, attendance_threshold, status)
  values ('Reference lecture', v_faculty, d_start, d_end, d_ls, d_le, 75, 'COMPLETED')
  returning id into v_lecture;
  insert into public.attendance_sessions (guest_lecture_id, student_id) values (v_lecture, v_student)
  returning id into v_session;

  delete from public.attendance_intervals where attendance_session_id = v_session;
  insert into public.attendance_intervals (attendance_session_id, start_time, end_time, last_heartbeat_at, closed_reason, verification_method, verification_status) values
    (v_session, d_start,                     '2026-09-01 12:30:00+05:30', '2026-09-01 12:30:00+05:30', 'PUNCH_OUT',   'SESSION', 'PASS'),
    (v_session, '2026-09-01 12:45:00+05:30', '2026-09-01 13:00:00+05:30', '2026-09-01 13:00:00+05:30', 'LUNCH_START', 'SESSION', 'PASS'),
    (v_session, '2026-09-01 14:00:00+05:30', '2026-09-01 16:00:00+05:30', '2026-09-01 16:00:00+05:30', 'PUNCH_OUT',   'SESSION', 'PASS'),
    (v_session, '2026-09-01 16:20:00+05:30', d_end,                       d_end,                       'SESSION_END', 'SESSION', 'PASS');
  perform public.recompute_attendance_session(v_session);
  select jsonb_build_object('m', verified_seconds / 60, 'p', attendance_percentage, 'r', result)
    into v_after from public.attendance_sessions where id = v_session;
  name := 'canonical — interrupted but comfortably present';
  expected := '325 min / 90.28% / PRESENT';
  actual := (v_after->>'m') || ' min / ' || (v_after->>'p') || '% / ' || (v_after->>'r');
  verdict := case when v_after->>'m' = '325' and v_after->>'p' = '90.28' and v_after->>'r' = 'PRESENT' then 'PASS' else 'FAIL' end;
  return next;

  delete from public.attendance_intervals where attendance_session_id = v_session;
  insert into public.attendance_intervals (attendance_session_id, start_time, end_time, last_heartbeat_at, closed_reason, verification_method, verification_status)
  values (v_session, d_start, d_end, d_end, 'SESSION_END', 'SESSION', 'PASS');
  perform public.recompute_attendance_session(v_session);
  select jsonb_build_object('m', verified_seconds / 60, 'p', attendance_percentage, 'r', result)
    into v_after from public.attendance_sessions where id = v_session;
  name := 'perfect attendance — one interval spanning lunch reads exactly 100%';
  expected := '360 min / 100.00% / PRESENT';
  actual := (v_after->>'m') || ' min / ' || (v_after->>'p') || '% / ' || (v_after->>'r');
  verdict := case when v_after->>'m' = '360' and v_after->>'p' = '100.00' and v_after->>'r' = 'PRESENT' then 'PASS' else 'FAIL' end;
  return next;

  delete from public.attendance_intervals where attendance_session_id = v_session;
  insert into public.attendance_intervals (attendance_session_id, start_time, end_time, last_heartbeat_at, closed_reason, verification_method, verification_status)
  values (v_session, '2026-09-01 12:30:00+05:30', '2026-09-01 14:30:00+05:30', '2026-09-01 14:30:00+05:30', 'PUNCH_OUT', 'SESSION', 'PASS');
  perform public.recompute_attendance_session(v_session);
  select jsonb_build_object('m', verified_seconds / 60, 'p', attendance_percentage, 'r', result)
    into v_after from public.attendance_sessions where id = v_session;
  name := 'interval spanning lunch 12:30-14:30 — tests the overlap subtraction';
  expected := '60 min / 16.67% / ABSENT';
  actual := (v_after->>'m') || ' min / ' || (v_after->>'p') || '% / ' || (v_after->>'r');
  verdict := case when v_after->>'m' = '60' and v_after->>'p' = '16.67' and v_after->>'r' = 'ABSENT' then 'PASS' else 'FAIL' end;
  return next;

  delete from public.attendance_intervals where attendance_session_id = v_session;
  insert into public.attendance_intervals (attendance_session_id, start_time, end_time, last_heartbeat_at, closed_reason, verification_method, verification_status)
  values (v_session, '2026-09-01 11:00:00+05:30', d_end, d_end, 'SESSION_END', 'SESSION', 'PASS');
  perform public.recompute_attendance_session(v_session);
  select jsonb_build_object('m', verified_seconds / 60, 'p', attendance_percentage, 'r', result)
    into v_after from public.attendance_sessions where id = v_session;
  name := 'late joiner 11:00-17:00 — the denominator does not shrink for them';
  expected := '300 min / 83.33% / PRESENT';
  actual := (v_after->>'m') || ' min / ' || (v_after->>'p') || '% / ' || (v_after->>'r');
  verdict := case when v_after->>'m' = '300' and v_after->>'p' = '83.33' and v_after->>'r' = 'PRESENT' then 'PASS' else 'FAIL' end;
  return next;

  delete from public.attendance_intervals where attendance_session_id = v_session;
  insert into public.attendance_intervals (attendance_session_id, start_time, end_time, last_heartbeat_at, closed_reason, verification_method, verification_status) values
    (v_session, d_start, d_ls,                        d_ls,                        'LUNCH_START', 'SESSION', 'PASS'),
    (v_session, d_le,    '2026-09-01 15:30:00+05:30', '2026-09-01 15:30:00+05:30', 'PUNCH_OUT',   'SESSION', 'PASS');
  perform public.recompute_attendance_session(v_session);
  select jsonb_build_object('m', verified_seconds / 60, 'p', attendance_percentage, 'r', result)
    into v_after from public.attendance_sessions where id = v_session;
  name := 'exactly at threshold (270 of 270) — the comparison is >=, not >';
  expected := '270 min / 75.00% / PRESENT';
  actual := (v_after->>'m') || ' min / ' || (v_after->>'p') || '% / ' || (v_after->>'r');
  verdict := case when v_after->>'m' = '270' and v_after->>'p' = '75.00' and v_after->>'r' = 'PRESENT' then 'PASS' else 'FAIL' end;
  return next;

  delete from public.attendance_intervals where attendance_session_id = v_session;
  insert into public.attendance_intervals (attendance_session_id, start_time, end_time, last_heartbeat_at, closed_reason, verification_method, verification_status) values
    (v_session, d_start, d_ls,                        d_ls,                        'LUNCH_START', 'SESSION', 'PASS'),
    (v_session, d_le,    '2026-09-01 15:29:00+05:30', '2026-09-01 15:29:00+05:30', 'PUNCH_OUT',   'SESSION', 'PASS');
  perform public.recompute_attendance_session(v_session);
  select jsonb_build_object('m', verified_seconds / 60, 'p', attendance_percentage, 'r', result)
    into v_after from public.attendance_sessions where id = v_session;
  name := 'one minute short (269 of 270)';
  expected := '269 min / 74.72% / ABSENT';
  actual := (v_after->>'m') || ' min / ' || (v_after->>'p') || '% / ' || (v_after->>'r');
  verdict := case when v_after->>'m' = '269' and v_after->>'p' = '74.72' and v_after->>'r' = 'ABSENT' then 'PASS' else 'FAIL' end;
  return next;

  delete from public.attendance_intervals where attendance_session_id = v_session;
  insert into public.attendance_intervals (attendance_session_id, start_time, end_time, last_heartbeat_at, closed_reason, verification_method, verification_status)
  values (v_session, d_start, d_ls, d_ls, 'LUNCH_START', 'SESSION', 'PASS');
  insert into public.attendance_intervals (attendance_session_id, start_time, end_time, last_heartbeat_at, closed_reason, verification_method, verification_status)
  values (v_session, d_le, null, '2026-09-01 15:00:00+05:30', null, 'SESSION', 'PASS')
  returning id into v_id_a;
  perform public.recompute_attendance_session(v_session);
  select jsonb_build_object('m', verified_seconds / 60, 'p', attendance_percentage, 'r', result)
    into v_before from public.attendance_sessions where id = v_session;
  name := 'phone dies at 15:00 — an open interval credits only to last_heartbeat_at';
  expected := '240 min / 66.67% / ABSENT';
  actual := (v_before->>'m') || ' min / ' || (v_before->>'p') || '% / ' || (v_before->>'r');
  verdict := case when v_before->>'m' = '240' and v_before->>'p' = '66.67' and v_before->>'r' = 'ABSENT' then 'PASS' else 'FAIL' end;
  return next;

  perform public.ivb_close_interval(v_id_a, '2026-09-01 15:00:00+05:30', 'SWEEPER');
  perform public.recompute_attendance_session(v_session);
  select jsonb_build_object('m', verified_seconds / 60, 'p', attendance_percentage)
    into v_after from public.attendance_sessions where id = v_session;
  name := '  ...and the sweeper closing it later moves nothing';
  expected := (v_before->>'m') || ' min / ' || (v_before->>'p') || '%';
  actual := (v_after->>'m') || ' min / ' || (v_after->>'p') || '%';
  verdict := case when v_after->>'m' = v_before->>'m' and v_after->>'p' = v_before->>'p' then 'PASS' else 'FAIL' end;
  return next;

  update public.attendance_sessions set verified_seconds = 999999, attendance_percentage = 12.34, result = 'PRESENT'
   where id = v_session;
  perform public.recompute_attendance_session(v_session);
  select jsonb_build_object('m', verified_seconds / 60, 'p', attendance_percentage, 'r', result)
    into v_after from public.attendance_sessions where id = v_session;
  name := 'wiping the cached totals and recomputing from intervals reproduces them exactly';
  expected := (v_before->>'m') || ' min / ' || (v_before->>'p') || '% / ' || (v_before->>'r');
  actual := (v_after->>'m') || ' min / ' || (v_after->>'p') || '% / ' || (v_after->>'r');
  verdict := case when v_after->>'m' = v_before->>'m' and v_after->>'p' = v_before->>'p'
                   and v_after->>'r' = v_before->>'r' then 'PASS' else 'FAIL' end;
  return next;

  update public.guest_lectures set stopped_at = '2026-09-01 15:00:00+05:30' where id = v_lecture;
  delete from public.attendance_intervals where attendance_session_id = v_session;
  insert into public.attendance_intervals (attendance_session_id, start_time, end_time, last_heartbeat_at, closed_reason, verification_method, verification_status)
  values (v_session, d_start, '2026-09-01 15:00:00+05:30', '2026-09-01 15:00:00+05:30', 'SESSION_END', 'SESSION', 'PASS');
  v_payload := public.ivb_attendance_payload(v_session);
  name := 'faculty stops early at 15:00 — the denominator shrinks with effective_end';
  expected := 'total 240 min / verified 240 min / 100.00% / PRESENT';
  actual := 'total ' || ((v_payload->>'countable_total_seconds')::int / 60) || ' min / verified '
            || ((v_payload->>'verified_seconds')::int / 60) || ' min / ' || (v_payload->>'percentage') || '% / '
            || (v_payload->>'result');
  verdict := case when (v_payload->>'countable_total_seconds')::int = 14400
                   and (v_payload->>'verified_seconds')::int = 14400
                   and (v_payload->>'percentage')::numeric = 100.00
                   and v_payload->>'result' = 'PRESENT' then 'PASS' else 'FAIL' end;
  return next;
  update public.guest_lectures set stopped_at = null where id = v_lecture;

  update public.guest_lectures set attendance_threshold = 80 where id = v_lecture;
  v_payload := public.ivb_attendance_payload(v_session);
  name := 'required time at 80% is derived from the data, never a constant';
  expected := '288 min required';
  actual := ((v_payload->>'required_seconds')::int / 60) || ' min required';
  verdict := case when (v_payload->>'required_seconds')::int = 17280 then 'PASS' else 'FAIL' end;
  return next;

  update public.guest_lectures set attendance_threshold = 70 where id = v_lecture;
  v_payload := public.ivb_attendance_payload(v_session);
  name := 'required time at 70% is derived from the data, never a constant';
  expected := '252 min required';
  actual := ((v_payload->>'required_seconds')::int / 60) || ' min required';
  verdict := case when (v_payload->>'required_seconds')::int = 15120 then 'PASS' else 'FAIL' end;
  return next;

  delete from public.verification_events where attendance_session_id = v_session;
  delete from public.attendance_intervals where attendance_session_id = v_session;
  delete from public.attendance_sessions where id = v_session;
  delete from public.guest_lectures where id = v_lecture;
  delete from public.students where id = v_student;
  delete from public.faculty where id = v_faculty;
end;
$$;;
