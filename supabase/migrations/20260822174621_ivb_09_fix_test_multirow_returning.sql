-- Fix: `INSERT ... VALUES (a),(b) RETURNING id INTO v` returns two rows, which PL/pgSQL
-- refuses. Split the two inserts so the RETURNING applies to the open interval only.
create or replace function public.ivb_test_attendance()
returns table (name text, expected text, actual text, verdict text)
language plpgsql
set search_path = ''
as $$
declare
  v_faculty   uuid;
  v_student   uuid;
  v_lecture   uuid;
  v_live      uuid;
  v_session   uuid;
  v_payload   jsonb;
  v_open      record;
  v_before    jsonb;
  v_after     jsonb;
  v_count     int;
  v_id_a      uuid;

  -- The reference lecture: 10:00-17:00 with a 13:00-14:00 lunch, in Asia/Kolkata.
  -- 420 raw minutes - 60 lunch = 360 countable. At 75% that is 270 minutes.
  d_start timestamptz := '2026-09-01 10:00:00+05:30';
  d_end   timestamptz := '2026-09-01 17:00:00+05:30';
  d_ls    timestamptz := '2026-09-01 13:00:00+05:30';
  d_le    timestamptz := '2026-09-01 14:00:00+05:30';

  procedure_note text;
begin
  insert into public.faculty (full_name, email, base_role)
  values ('Test Harness', 'zz-test-harness@ivb.invalid', 'faculty')
  returning id into v_faculty;

  insert into public.students (roll_number, full_name)
  values ('ZZTEST-0001', 'Test Student')
  returning id into v_student;

  insert into public.guest_lectures (title, faculty_id, start_at, end_at, lunch_start_at, lunch_end_at, attendance_threshold, status)
  values ('Reference lecture', v_faculty, d_start, d_end, d_ls, d_le, 75, 'COMPLETED')
  returning id into v_lecture;

  insert into public.attendance_sessions (guest_lecture_id, student_id)
  values (v_lecture, v_student)
  returning id into v_session;

  -- 1. canonical
  delete from public.attendance_intervals where attendance_session_id = v_session;
  insert into public.attendance_intervals (attendance_session_id, start_time, end_time, last_heartbeat_at, closed_reason, verification_method, verification_status) values
    (v_session, d_start,                     '2026-09-01 12:30:00+05:30', '2026-09-01 12:30:00+05:30', 'PUNCH_OUT',   'SESSION', 'PASS'),
    (v_session, '2026-09-01 12:45:00+05:30', '2026-09-01 13:00:00+05:30', '2026-09-01 13:00:00+05:30', 'LUNCH_START', 'SESSION', 'PASS'),
    (v_session, '2026-09-01 14:00:00+05:30', '2026-09-01 16:00:00+05:30', '2026-09-01 16:00:00+05:30', 'PUNCH_OUT',   'SESSION', 'PASS'),
    (v_session, '2026-09-01 16:20:00+05:30', d_end,                       d_end,                       'SESSION_END', 'SESSION', 'PASS');
  perform public.recompute_attendance_session(v_session);
  select jsonb_build_object('minutes', verified_seconds / 60, 'pct', attendance_percentage, 'result', result)
    into v_after from public.attendance_sessions where id = v_session;
  name := 'canonical — interrupted but comfortably present';
  expected := '325 min / 90.28% / PRESENT';
  actual := (v_after->>'minutes') || ' min / ' || (v_after->>'pct') || '% / ' || (v_after->>'result');
  verdict := case when v_after->>'minutes' = '325' and v_after->>'pct' = '90.28' and v_after->>'result' = 'PRESENT' then 'PASS' else 'FAIL' end;
  return next;

  -- 2. perfect attendance
  delete from public.attendance_intervals where attendance_session_id = v_session;
  insert into public.attendance_intervals (attendance_session_id, start_time, end_time, last_heartbeat_at, closed_reason, verification_method, verification_status)
  values (v_session, d_start, d_end, d_end, 'SESSION_END', 'SESSION', 'PASS');
  perform public.recompute_attendance_session(v_session);
  select jsonb_build_object('minutes', verified_seconds / 60, 'pct', attendance_percentage, 'result', result)
    into v_after from public.attendance_sessions where id = v_session;
  name := 'perfect attendance (single interval spans lunch)';
  expected := '360 min / 100.00% / PRESENT';
  actual := (v_after->>'minutes') || ' min / ' || (v_after->>'pct') || '% / ' || (v_after->>'result');
  verdict := case when v_after->>'minutes' = '360' and v_after->>'pct' = '100.00' and v_after->>'result' = 'PRESENT' then 'PASS' else 'FAIL' end;
  return next;

  -- 3. interval spanning lunch
  delete from public.attendance_intervals where attendance_session_id = v_session;
  insert into public.attendance_intervals (attendance_session_id, start_time, end_time, last_heartbeat_at, closed_reason, verification_method, verification_status)
  values (v_session, '2026-09-01 12:30:00+05:30', '2026-09-01 14:30:00+05:30', '2026-09-01 14:30:00+05:30', 'PUNCH_OUT', 'SESSION', 'PASS');
  perform public.recompute_attendance_session(v_session);
  select jsonb_build_object('minutes', verified_seconds / 60, 'pct', attendance_percentage, 'result', result)
    into v_after from public.attendance_sessions where id = v_session;
  name := 'interval spanning lunch 12:30-14:30';
  expected := '60 min / 16.67% / ABSENT';
  actual := (v_after->>'minutes') || ' min / ' || (v_after->>'pct') || '% / ' || (v_after->>'result');
  verdict := case when v_after->>'minutes' = '60' and v_after->>'pct' = '16.67' and v_after->>'result' = 'ABSENT' then 'PASS' else 'FAIL' end;
  return next;

  -- 4. late joiner
  delete from public.attendance_intervals where attendance_session_id = v_session;
  insert into public.attendance_intervals (attendance_session_id, start_time, end_time, last_heartbeat_at, closed_reason, verification_method, verification_status)
  values (v_session, '2026-09-01 11:00:00+05:30', d_end, d_end, 'SESSION_END', 'SESSION', 'PASS');
  perform public.recompute_attendance_session(v_session);
  select jsonb_build_object('minutes', verified_seconds / 60, 'pct', attendance_percentage, 'result', result)
    into v_after from public.attendance_sessions where id = v_session;
  name := 'late joiner 11:00-17:00 — still present, still penalised';
  expected := '300 min / 83.33% / PRESENT';
  actual := (v_after->>'minutes') || ' min / ' || (v_after->>'pct') || '% / ' || (v_after->>'result');
  verdict := case when v_after->>'minutes' = '300' and v_after->>'pct' = '83.33' and v_after->>'result' = 'PRESENT' then 'PASS' else 'FAIL' end;
  return next;

  -- 5. exactly at threshold
  delete from public.attendance_intervals where attendance_session_id = v_session;
  insert into public.attendance_intervals (attendance_session_id, start_time, end_time, last_heartbeat_at, closed_reason, verification_method, verification_status) values
    (v_session, d_start, d_ls,                        d_ls,                        'LUNCH_START', 'SESSION', 'PASS'),
    (v_session, d_le,    '2026-09-01 15:30:00+05:30', '2026-09-01 15:30:00+05:30', 'PUNCH_OUT',   'SESSION', 'PASS');
  perform public.recompute_attendance_session(v_session);
  select jsonb_build_object('minutes', verified_seconds / 60, 'pct', attendance_percentage, 'result', result)
    into v_after from public.attendance_sessions where id = v_session;
  name := 'exactly at threshold (270 of 270) — the comparison is >=, not >';
  expected := '270 min / 75.00% / PRESENT';
  actual := (v_after->>'minutes') || ' min / ' || (v_after->>'pct') || '% / ' || (v_after->>'result');
  verdict := case when v_after->>'minutes' = '270' and v_after->>'pct' = '75.00' and v_after->>'result' = 'PRESENT' then 'PASS' else 'FAIL' end;
  return next;

  -- 6. one minute short
  delete from public.attendance_intervals where attendance_session_id = v_session;
  insert into public.attendance_intervals (attendance_session_id, start_time, end_time, last_heartbeat_at, closed_reason, verification_method, verification_status) values
    (v_session, d_start, d_ls,                        d_ls,                        'LUNCH_START', 'SESSION', 'PASS'),
    (v_session, d_le,    '2026-09-01 15:29:00+05:30', '2026-09-01 15:29:00+05:30', 'PUNCH_OUT',   'SESSION', 'PASS');
  perform public.recompute_attendance_session(v_session);
  select jsonb_build_object('minutes', verified_seconds / 60, 'pct', attendance_percentage, 'result', result)
    into v_after from public.attendance_sessions where id = v_session;
  name := 'one minute short (269 of 270)';
  expected := '269 min / 74.72% / ABSENT';
  actual := (v_after->>'minutes') || ' min / ' || (v_after->>'pct') || '% / ' || (v_after->>'result');
  verdict := case when v_after->>'minutes' = '269' and v_after->>'pct' = '74.72' and v_after->>'result' = 'ABSENT' then 'PASS' else 'FAIL' end;
  return next;

  -- 7. phone dies and never returns
  delete from public.attendance_intervals where attendance_session_id = v_session;
  insert into public.attendance_intervals (attendance_session_id, start_time, end_time, last_heartbeat_at, closed_reason, verification_method, verification_status)
  values (v_session, d_start, d_ls, d_ls, 'LUNCH_START', 'SESSION', 'PASS');
  insert into public.attendance_intervals (attendance_session_id, start_time, end_time, last_heartbeat_at, closed_reason, verification_method, verification_status)
  values (v_session, d_le, null, '2026-09-01 15:00:00+05:30', null, 'SESSION', 'PASS')
  returning id into v_id_a;
  perform public.recompute_attendance_session(v_session);
  select jsonb_build_object('minutes', verified_seconds / 60, 'pct', attendance_percentage, 'result', result)
    into v_before from public.attendance_sessions where id = v_session;
  name := 'phone dies at 15:00 — an open interval credits only to last_heartbeat_at';
  expected := '240 min / 66.67% / ABSENT';
  actual := (v_before->>'minutes') || ' min / ' || (v_before->>'pct') || '% / ' || (v_before->>'result');
  verdict := case when v_before->>'minutes' = '240' and v_before->>'pct' = '66.67' and v_before->>'result' = 'ABSENT' then 'PASS' else 'FAIL' end;
  return next;

  -- 7b. sweeping it must not move the number
  perform public.ivb_close_interval(v_id_a, '2026-09-01 15:00:00+05:30', 'SWEEPER');
  perform public.recompute_attendance_session(v_session);
  select jsonb_build_object('minutes', verified_seconds / 60, 'pct', attendance_percentage)
    into v_after from public.attendance_sessions where id = v_session;
  name := '  ...and the sweeper closing it changes nothing';
  expected := (v_before->>'minutes') || ' min / ' || (v_before->>'pct') || '%';
  actual := (v_after->>'minutes') || ' min / ' || (v_after->>'pct') || '%';
  verdict := case when v_after->>'minutes' = v_before->>'minutes' and v_after->>'pct' = v_before->>'pct' then 'PASS' else 'FAIL' end;
  return next;

  -- 8. recompute from intervals alone reproduces the cached totals exactly
  update public.attendance_sessions
     set verified_seconds = 999999, attendance_percentage = 12.34, result = 'PRESENT'
   where id = v_session;
  perform public.recompute_attendance_session(v_session);
  select jsonb_build_object('minutes', verified_seconds / 60, 'pct', attendance_percentage, 'result', result)
    into v_after from public.attendance_sessions where id = v_session;
  name := 'wiping the cached totals and recomputing reproduces them exactly';
  expected := (v_before->>'minutes') || ' min / ' || (v_before->>'pct') || '% / ' || (v_before->>'result');
  actual := (v_after->>'minutes') || ' min / ' || (v_after->>'pct') || '% / ' || (v_after->>'result');
  verdict := case when v_after->>'minutes' = v_before->>'minutes'
                   and v_after->>'pct' = v_before->>'pct'
                   and v_after->>'result' = v_before->>'result' then 'PASS' else 'FAIL' end;
  return next;

  -- 9. faculty stops early
  update public.guest_lectures set stopped_at = '2026-09-01 15:00:00+05:30' where id = v_lecture;
  delete from public.attendance_intervals where attendance_session_id = v_session;
  insert into public.attendance_intervals (attendance_session_id, start_time, end_time, last_heartbeat_at, closed_reason, verification_method, verification_status)
  values (v_session, d_start, '2026-09-01 15:00:00+05:30', '2026-09-01 15:00:00+05:30', 'SESSION_END', 'SESSION', 'PASS');
  perform public.recompute_attendance_session(v_session);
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

  -- 10-11. required time is derived, never a constant
  update public.guest_lectures set attendance_threshold = 80 where id = v_lecture;
  v_payload := public.ivb_attendance_payload(v_session);
  name := 'threshold 80% of 360 min is derived from the data';
  expected := '288 min required';
  actual := ((v_payload->>'required_seconds')::int / 60) || ' min required';
  verdict := case when (v_payload->>'required_seconds')::int = 17280 then 'PASS' else 'FAIL' end;
  return next;

  update public.guest_lectures set attendance_threshold = 70 where id = v_lecture;
  v_payload := public.ivb_attendance_payload(v_session);
  name := 'threshold 70% of 360 min is derived from the data';
  expected := '252 min required';
  actual := ((v_payload->>'required_seconds')::int / 60) || ' min required';
  verdict := case when (v_payload->>'required_seconds')::int = 15120 then 'PASS' else 'FAIL' end;
  return next;
  update public.guest_lectures set attendance_threshold = 75 where id = v_lecture;

  -- ===================== PART B — the heartbeat protocol =====================
  insert into public.guest_lectures (title, faculty_id, start_at, end_at, attendance_threshold, status)
  values ('Live harness lecture', v_faculty, now() - interval '2 hours', now() + interval '2 hours', 75, 'ACTIVE')
  returning id into v_live;

  -- 12. punch-in opens exactly one interval
  v_payload := public.ivb_punch_in(v_student, v_live, 'SESSION', null, null);
  select count(*) into v_count
    from public.attendance_intervals i
    join public.attendance_sessions s on s.id = i.attendance_session_id
   where s.guest_lecture_id = v_live and i.end_time is null;
  name := 'punch-in opens exactly one open interval';
  expected := 'ok=true, 1 open interval';
  actual := 'ok=' || (v_payload->>'ok') || ', ' || v_count || ' open interval(s)';
  verdict := case when (v_payload->>'ok')::boolean and v_count = 1 then 'PASS' else 'FAIL' end;
  return next;

  -- 13. duplicate punch-in refused
  v_payload := public.ivb_punch_in(v_student, v_live, 'SESSION', null, null);
  select count(*) into v_count
    from public.attendance_intervals i
    join public.attendance_sessions s on s.id = i.attendance_session_id
   where s.guest_lecture_id = v_live and i.end_time is null;
  name := 'duplicate punch-in is refused and opens no second interval';
  expected := 'ok=false, error=ALREADY_OPEN, 1 open interval';
  actual := 'ok=' || (v_payload->>'ok') || ', error=' || coalesce(v_payload->>'error', 'none') || ', ' || v_count || ' open interval(s)';
  verdict := case when not (v_payload->>'ok')::boolean and v_payload->>'error' = 'ALREADY_OPEN' and v_count = 1 then 'PASS' else 'FAIL' end;
  return next;

  -- 14. gap inside the grace window continues the same interval
  select i.* into v_open
    from public.attendance_intervals i
    join public.attendance_sessions s on s.id = i.attendance_session_id
   where s.guest_lecture_id = v_live and i.end_time is null;
  v_id_a := v_open.id;
  update public.attendance_intervals set last_heartbeat_at = now() - interval '70 seconds' where id = v_id_a;
  v_payload := public.ivb_heartbeat(v_student, v_live, 'PASS', 'SESSION', null, null, null, null);
  select count(*) into v_count from public.attendance_intervals where id = v_id_a and end_time is null;
  name := 'heartbeat gap of 70s (grace is 90s) continues the same interval';
  expected := 'CONTINUE';
  actual := case when v_count = 1 then 'CONTINUE' else 'interval was replaced' end;
  verdict := case when v_count = 1 then 'PASS' else 'FAIL' end;
  return next;

  -- 15. gap beyond the grace window splits
  update public.attendance_intervals set last_heartbeat_at = now() - interval '300 seconds' where id = v_id_a;
  v_payload := public.ivb_heartbeat(v_student, v_live, 'PASS', 'SESSION', null, null, null, null);
  select closed_reason into procedure_note from public.attendance_intervals where id = v_id_a;
  select count(*) into v_count
    from public.attendance_intervals i
    join public.attendance_sessions s on s.id = i.attendance_session_id
   where s.guest_lecture_id = v_live and i.end_time is null and i.id <> v_id_a;
  name := 'heartbeat gap of 300s splits: old closes at last_heartbeat_at, new opens at now';
  expected := 'HEARTBEAT_TIMEOUT + 1 new open interval';
  actual := 'old closed ' || coalesce(procedure_note, 'still open') || ', ' || v_count || ' new open interval(s)';
  verdict := case when procedure_note = 'HEARTBEAT_TIMEOUT' and v_count = 1 then 'PASS' else 'FAIL' end;
  return next;

  -- 16. verification loss pauses and preserves earned time
  select i.* into v_open
    from public.attendance_intervals i
    join public.attendance_sessions s on s.id = i.attendance_session_id
   where s.guest_lecture_id = v_live and i.end_time is null;
  update public.attendance_intervals set last_heartbeat_at = now() - interval '30 seconds' where id = v_open.id;
  select id into v_id_a from public.attendance_sessions where guest_lecture_id = v_live and student_id = v_student;
  select verified_seconds into v_count from public.attendance_sessions where id = v_id_a;

  v_payload := public.ivb_heartbeat(v_student, v_live, 'FAIL', 'NETWORK', 'NETWORK_NOT_CAMPUS', null, null, null);
  name := 'verification loss pauses accrual, surfaces the reason, and loses no earned time';
  expected := 'PAUSED / NETWORK_NOT_CAMPUS / verified not reduced';
  actual := (v_payload->'payload'->>'status') || ' / '
            || coalesce(v_payload->'payload'->>'pause_reason', 'none') || ' / verified '
            || (v_payload->'payload'->>'verified_seconds') || 's';
  verdict := case when v_payload->'payload'->>'status' = 'PAUSED'
                   and v_payload->'payload'->>'pause_reason' = 'NETWORK_NOT_CAMPUS'
                   and (v_payload->'payload'->>'verified_seconds')::int >= v_count then 'PASS' else 'FAIL' end;
  return next;

  -- 17. verification restored resumes in a new interval
  v_payload := public.ivb_heartbeat(v_student, v_live, 'PASS', 'SESSION', null, null, null, null);
  name := 'verification restored resumes counting in a new interval';
  expected := 'COUNTING, an interval is open';
  actual := (v_payload->'payload'->>'status') || ', interval_open=' || (v_payload->'payload'->>'interval_open');
  verdict := case when v_payload->'payload'->>'status' = 'COUNTING'
                   and (v_payload->'payload'->>'interval_open')::boolean then 'PASS' else 'FAIL' end;
  return next;

  -- 18. punch-out closes at now()
  v_payload := public.ivb_punch_out(v_student, v_live);
  select i.closed_reason into procedure_note
    from public.attendance_intervals i
    join public.attendance_sessions s on s.id = i.attendance_session_id
   where s.guest_lecture_id = v_live
   order by i.start_time desc limit 1;
  name := 'punch-out closes the open interval at now(), because the request is the proof';
  expected := 'PUNCH_OUT, nothing left open';
  actual := coalesce(procedure_note, 'null') || ', interval_open=' || (v_payload->'payload'->>'interval_open');
  verdict := case when procedure_note = 'PUNCH_OUT'
                   and not (v_payload->'payload'->>'interval_open')::boolean then 'PASS' else 'FAIL' end;
  return next;

  -- 19. two open intervals are impossible — enforced by the database
  begin
    select id into v_id_a from public.attendance_sessions where guest_lecture_id = v_live and student_id = v_student;
    insert into public.attendance_intervals (attendance_session_id, start_time, last_heartbeat_at, verification_method, verification_status)
    values (v_id_a, now(), now(), 'SESSION', 'PASS');
    insert into public.attendance_intervals (attendance_session_id, start_time, last_heartbeat_at, verification_method, verification_status)
    values (v_id_a, now(), now(), 'SESSION', 'PASS');
    name := 'two concurrent open intervals are impossible';
    expected := 'unique_violation';
    actual := 'both inserts succeeded';
    verdict := 'FAIL';
  exception when unique_violation then
    name := 'two concurrent open intervals are impossible (partial unique index)';
    expected := 'unique_violation';
    actual := 'unique_violation raised by the index';
    verdict := 'PASS';
  end;
  return next;

  -- 20. lunch reports LUNCH_BREAK, not PAUSED
  update public.guest_lectures
     set lunch_start_at = now() - interval '10 minutes',
         lunch_end_at   = now() + interval '50 minutes'
   where id = v_live;
  v_payload := public.ivb_heartbeat(v_student, v_live, 'PASS', 'SESSION', null, null, null, null);
  name := 'inside lunch the state is LUNCH_BREAK, and nothing accrues';
  expected := 'LUNCH_BREAK';
  actual := (v_payload->'payload'->>'status');
  verdict := case when v_payload->'payload'->>'status' = 'LUNCH_BREAK' then 'PASS' else 'FAIL' end;
  return next;

  -- 21. a verification failure during lunch is still not a penalty
  v_payload := public.ivb_heartbeat(v_student, v_live, 'FAIL', 'NETWORK', 'NETWORK_NOT_CAMPUS', null, null, null);
  name := 'a verification failure during lunch does not penalise the student';
  expected := 'LUNCH_BREAK (not PAUSED)';
  actual := (v_payload->'payload'->>'status');
  verdict := case when v_payload->'payload'->>'status' = 'LUNCH_BREAK' then 'PASS' else 'FAIL' end;
  return next;

  -- ---- Clean up --------------------------------------------------------
  delete from public.verification_events where attendance_session_id in
    (select id from public.attendance_sessions where guest_lecture_id in (v_lecture, v_live));
  delete from public.attendance_intervals where attendance_session_id in
    (select id from public.attendance_sessions where guest_lecture_id in (v_lecture, v_live));
  delete from public.attendance_sessions where guest_lecture_id in (v_lecture, v_live);
  delete from public.guest_lectures where id in (v_lecture, v_live);
  delete from public.students where id = v_student;
  delete from public.faculty where id = v_faculty;
end;
$$;;
