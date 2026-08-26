-- IVB Smart Attendance — Migration 26
-- Phase 8: the rate limits, executable.
--
-- Two different mechanisms, easy to conflate:
--
--   THE LOGIN LOCKOUT protects an ACCOUNT. Five failures against one identifier in fifteen
--   minutes, or twenty from one address, and further attempts are refused — with the same
--   generic message as a wrong PIN, so a lockout is not itself a signal that the identifier
--   was real.
--
--   THE HEARTBEAT THROTTLE protects the SERVER. It is not a security control at all: a beat
--   arriving too soon is answered with the authoritative payload and simply performs no
--   write. It is safe precisely because it cannot cost a student anything — last_heartbeat_at
--   ends up at most fifteen seconds stale, far inside the ninety-second grace window.

create or replace function public.ivb_test_rate_limits()
returns table (name text, expected text, actual text, verdict text)
language plpgsql
set search_path = ''
as $$
declare
  v_id      text := 'zz-rate-test-identifier';
  v_id2     text := 'zz-rate-test-identifier-2';
  v_ip      text := 'zz-rate-test-ip';
  v_faculty uuid;
  v_student uuid;
  v_lecture uuid;
  v_session uuid;
  v_open    uuid;
  v_res     jsonb;
  v_before  timestamptz;
  v_after   timestamptz;
begin
  -- ===== The login lockout ==============================================
  delete from public.login_attempts where identifier_hash in (v_id, v_id2) or ip_hash = v_ip;

  name := 'a clean identifier is not limited';
  expected := 'false';
  actual := public.ivb_login_rate_limited(v_id, null)::text;
  verdict := case when not public.ivb_login_rate_limited(v_id, null) then 'PASS' else 'FAIL' end;
  return next;

  insert into public.login_attempts (identifier_hash, outcome)
  select v_id, 'INVALID' from generate_series(1, 4);

  name := 'four failures is not yet a lockout';
  expected := 'false';
  actual := public.ivb_login_rate_limited(v_id, null)::text;
  verdict := case when not public.ivb_login_rate_limited(v_id, null) then 'PASS' else 'FAIL' end;
  return next;

  insert into public.login_attempts (identifier_hash, outcome) values (v_id, 'INVALID');

  name := 'the fifth failure in fifteen minutes locks the identifier out';
  expected := 'true';
  actual := public.ivb_login_rate_limited(v_id, null)::text;
  verdict := case when public.ivb_login_rate_limited(v_id, null) then 'PASS' else 'FAIL' end;
  return next;

  -- Successes must not count. Otherwise a student signing in and out five times in a lecture
  -- would lock themselves out of their own attendance.
  delete from public.login_attempts where identifier_hash = v_id;
  insert into public.login_attempts (identifier_hash, outcome)
  select v_id, 'SUCCESS' from generate_series(1, 10);

  name := 'successful sign-ins never count towards a lockout';
  expected := 'false';
  actual := public.ivb_login_rate_limited(v_id, null)::text;
  verdict := case when not public.ivb_login_rate_limited(v_id, null) then 'PASS' else 'FAIL' end;
  return next;

  -- The window must actually slide, or a single bad afternoon locks someone out forever.
  delete from public.login_attempts where identifier_hash = v_id;
  insert into public.login_attempts (identifier_hash, outcome, occurred_at)
  select v_id, 'INVALID', now() - interval '16 minutes' from generate_series(1, 10);

  name := 'failures older than fifteen minutes have expired — the window slides';
  expected := 'false';
  actual := public.ivb_login_rate_limited(v_id, null)::text;
  verdict := case when not public.ivb_login_rate_limited(v_id, null) then 'PASS' else 'FAIL' end;
  return next;

  -- ===== The per-address limit ==========================================
  delete from public.login_attempts where identifier_hash in (v_id, v_id2) or ip_hash = v_ip;
  insert into public.login_attempts (identifier_hash, ip_hash, outcome)
  select v_id2 || g::text, v_ip, 'INVALID' from generate_series(1, 19) g;

  name := 'nineteen failures from one address, across different identifiers, is allowed';
  expected := 'false';
  actual := public.ivb_login_rate_limited('zz-untouched-identifier', v_ip)::text;
  verdict := case when not public.ivb_login_rate_limited('zz-untouched-identifier', v_ip)
             then 'PASS' else 'FAIL' end;
  return next;

  insert into public.login_attempts (identifier_hash, ip_hash, outcome)
  values (v_id2 || '20', v_ip, 'INVALID');

  name := 'the twentieth stops the ADDRESS, even for an identifier it has not tried yet';
  expected := 'true';
  actual := public.ivb_login_rate_limited('zz-untouched-identifier', v_ip)::text;
  verdict := case when public.ivb_login_rate_limited('zz-untouched-identifier', v_ip)
             then 'PASS' else 'FAIL' end;
  return next;

  name := '  ...while a different address is unaffected';
  expected := 'false';
  actual := public.ivb_login_rate_limited('zz-untouched-identifier', 'zz-some-other-ip')::text;
  verdict := case when not public.ivb_login_rate_limited('zz-untouched-identifier', 'zz-some-other-ip')
             then 'PASS' else 'FAIL' end;
  return next;

  delete from public.login_attempts
   where identifier_hash like 'zz-rate-test%' or ip_hash = v_ip;

  -- ===== The heartbeat write throttle ===================================
  insert into public.faculty (full_name, email)
  values ('Rate Harness', 'zz-rate-harness@ivb.invalid') returning id into v_faculty;
  insert into public.students (roll_number, full_name)
  values ('ZZTEST-RATE1', 'Rate Student') returning id into v_student;
  insert into public.guest_lectures (title, faculty_id, start_at, end_at, attendance_threshold, status)
  values ('Rate harness lecture', v_faculty,
          now() - interval '1 hour', now() + interval '2 hours', 75, 'ACTIVE')
  returning id into v_lecture;

  perform public.ivb_punch_in(v_student, v_lecture, 'SESSION', null, null);
  select id into v_session from public.attendance_sessions
   where guest_lecture_id = v_lecture and student_id = v_student;
  select id into v_open from public.attendance_intervals
   where attendance_session_id = v_session and end_time is null;

  -- A beat arriving immediately after another: throttled, no write.
  select last_heartbeat_at into v_before from public.attendance_intervals where id = v_open;
  v_res := public.ivb_heartbeat(v_student, v_lecture, 'PASS', 'SESSION', null, null, null, null);

  name := 'a beat arriving under fifteen seconds after the last is answered, but writes nothing';
  expected := 'ok=true, throttled=true';
  actual := 'ok=' || (v_res->>'ok') || ', throttled=' || coalesce(v_res->>'throttled', 'false');
  verdict := case when (v_res->>'ok')::boolean
                   and coalesce((v_res->>'throttled')::boolean, false) then 'PASS' else 'FAIL' end;
  return next;

  name := '  ...and it still returns the authoritative figures rather than an error';
  expected := 'a payload with verified_seconds';
  actual := case when v_res->'payload' ? 'verified_seconds'
                 then 'payload present, verified ' || (v_res->'payload'->>'verified_seconds') || 's'
                 else 'no payload' end;
  verdict := case when v_res->'payload' ? 'verified_seconds' then 'PASS' else 'FAIL' end;
  return next;

  -- Throttling must not cost the student anything: the interval is untouched, and
  -- last_heartbeat_at stays well inside the grace window.
  select last_heartbeat_at into v_after from public.attendance_intervals where id = v_open;
  name := 'the throttle never costs a student time — the interval is untouched';
  expected := 'last_heartbeat_at unchanged, still open, staleness far inside the 90s grace';
  actual := 'unchanged=' || (v_before = v_after)::text
            || ', staleness ' || round(extract(epoch from (now() - v_after)))::text || 's';
  verdict := case when v_before = v_after
                   and extract(epoch from (now() - v_after)) < public.ivb_grace_window_seconds()
             then 'PASS' else 'FAIL' end;
  return next;

  -- A beat at the normal 30s cadence is NOT throttled.
  update public.attendance_intervals
     set start_time = now() - interval '30 minutes', last_heartbeat_at = now() - interval '30 seconds'
   where id = v_open;

  v_res := public.ivb_heartbeat(v_student, v_lecture, 'PASS', 'SESSION', null, null, null, null);
  select last_heartbeat_at into v_after from public.attendance_intervals where id = v_open;

  name := 'a normal 30-second beat is NOT throttled and does extend the interval';
  expected := 'throttled absent, last_heartbeat_at moved to now';
  actual := 'throttled=' || coalesce(v_res->>'throttled', 'false')
            || ', last_heartbeat_at is now=' || (v_after = now())::text;
  verdict := case when coalesce((v_res->>'throttled')::boolean, false) = false
                   and v_after = now() then 'PASS' else 'FAIL' end;
  return next;

  -- A FAILING beat must never be throttled: a verification loss has to be acted on the
  -- moment it is reported, however soon after the last beat it arrives.
  update public.attendance_intervals set last_heartbeat_at = now() where id = v_open;
  v_res := public.ivb_heartbeat(v_student, v_lecture, 'FAIL', 'NETWORK', 'NETWORK_NOT_CAMPUS',
                                null, null, null);

  name := 'a FAILING beat is never throttled — a verification loss is acted on at once';
  expected := 'status=PAUSED';
  actual := 'throttled=' || coalesce(v_res->>'throttled', 'false')
            || ', status=' || (v_res->'payload'->>'status');
  verdict := case when coalesce((v_res->>'throttled')::boolean, false) = false
                   and v_res->'payload'->>'status' = 'PAUSED' then 'PASS' else 'FAIL' end;
  return next;

  -- ===== Clean up =======================================================
  delete from public.verification_events where attendance_session_id = v_session;
  delete from public.attendance_intervals where attendance_session_id = v_session;
  delete from public.attendance_sessions where id = v_session;
  delete from public.guest_lectures where id = v_lecture;
  delete from public.students where id = v_student;
  delete from public.faculty where id = v_faculty;
end;
$$;

comment on function public.ivb_test_rate_limits() is
  'The login lockout (which protects an account) and the heartbeat write throttle (which
   protects the server, and is proven here to cost a student nothing).';

revoke execute on function public.ivb_test_rate_limits() from public, anon, authenticated;
grant execute on function public.ivb_test_rate_limits() to service_role;;
