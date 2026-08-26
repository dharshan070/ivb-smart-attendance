-- IVB Smart Attendance — Migration 11
-- Read paths, a heartbeat write throttle, and the scheduled sweeper.

-- ---------------------------------------------------------------------------
-- ivb_active_lecture — the lecture a student can join right now.
--
-- The window test uses now(), so the SERVER decides what is live. required_seconds is
-- derived here too: computing ceil(total * threshold / 100) in TypeScript would be a
-- second copy of the attendance math, free to drift from the first.
--
-- AUDIENCE: the specification's schema has no enrolment or class link on guest_lectures,
-- so a guest lecture is visible to every active student. If lectures ever need an
-- audience, that belongs here and in a new table — not as a filter in a page component.
-- ---------------------------------------------------------------------------
create or replace function public.ivb_active_lecture(p_student_id uuid)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  l               record;
  v_effective_end timestamptz;
  v_total         int;
  v_faculty       text;
begin
  if not exists (select 1 from public.students where id = p_student_id and status = 'active') then
    return jsonb_build_object('lecture', null);
  end if;

  select * into l
    from public.guest_lectures
   where status in ('SCHEDULED', 'ACTIVE', 'LUNCH_BREAK')
     and now() >= start_at
     and now() < coalesce(stopped_at, end_at)
   order by start_at
   limit 1;

  if not found then
    return jsonb_build_object('lecture', null);
  end if;

  v_effective_end := coalesce(l.stopped_at, l.end_at);
  v_total := public.countable_seconds(l.start_at, v_effective_end, l.lunch_start_at, l.lunch_end_at);
  select f.full_name into v_faculty from public.faculty f where f.id = l.faculty_id;

  return jsonb_build_object('lecture', jsonb_build_object(
    'id',                           l.id,
    'title',                        l.title,
    'description',                  l.description,
    'faculty_name',                 v_faculty,
    'start_at',                     l.start_at,
    'end_at',                       l.end_at,
    'effective_end',                v_effective_end,
    'lunch_start_at',               l.lunch_start_at,
    'lunch_end_at',                 l.lunch_end_at,
    'attendance_threshold',         l.attendance_threshold,
    'status',                       l.status,
    'countable_total_seconds',      v_total,
    'required_seconds',             ceil(v_total * l.attendance_threshold / 100.0)::int,
    'require_network_verification', l.require_network_verification,
    'require_face_verification',    l.require_face_verification,
    'server_time',                  now()
  ));
end;
$$;

-- ---------------------------------------------------------------------------
-- ivb_student_history — past lectures with verified time, percentage and result.
-- ---------------------------------------------------------------------------
create or replace function public.ivb_student_history(p_student_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce(jsonb_agg(row order by row->>'start_at' desc), '[]'::jsonb)
  from (
    select jsonb_build_object(
             'attendance_session_id',   s.id,
             'lecture_id',              l.id,
             'title',                   l.title,
             'start_at',                l.start_at,
             'end_at',                  l.end_at,
             'verified_seconds',        s.verified_seconds,
             'countable_total_seconds', public.countable_seconds(
                                          l.start_at, coalesce(l.stopped_at, l.end_at),
                                          l.lunch_start_at, l.lunch_end_at),
             'required_seconds',        ceil(public.countable_seconds(
                                          l.start_at, coalesce(l.stopped_at, l.end_at),
                                          l.lunch_start_at, l.lunch_end_at)
                                          * l.attendance_threshold / 100.0)::int,
             'attendance_threshold',    l.attendance_threshold,
             'percentage',              s.attendance_percentage,
             'result',                  s.result,
             'status',                  s.status,
             'is_final',                s.is_final
           ) as row
      from public.attendance_sessions s
      join public.guest_lectures l on l.id = s.guest_lecture_id
     where s.student_id = p_student_id
     order by l.start_at desc
     limit 100
  ) rows;
$$;

-- ---------------------------------------------------------------------------
-- Heartbeat write throttle.
--
-- A beat arriving less than 15 seconds after the last confirmed one is answered with the
-- authoritative payload but performs NO write. With a 30s client period this never fires
-- for a well-behaved client; it caps a misbehaving or retrying one at four writes a
-- minute, which is the rate limit the contract asks for.
--
-- This is safe precisely because it cannot cost the student anything: last_heartbeat_at is
-- at most 15 seconds stale, far inside the 90-second grace window, so nothing closes and
-- nothing is lost.
-- ---------------------------------------------------------------------------
create or replace function public.ivb_heartbeat(
  p_student_id              uuid,
  p_lecture_id              uuid,
  p_verification_status     text,
  p_verification_method     text,
  p_failure_reason          text,
  p_client_ip_hash          text,
  p_device_fingerprint_hash text,
  p_client_clock            timestamptz
) returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  l               record;
  v_effective_end timestamptz;
  v_session_id    uuid;
  v_open          record;
  v_in_lunch      boolean;
  v_gap           numeric;
  v_grace         int := public.ivb_grace_window_seconds();
  v_last_ok       timestamptz;
begin
  perform public.ivb_sync_lecture(p_lecture_id);

  select * into l from public.guest_lectures where id = p_lecture_id;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'NO_SUCH_LECTURE', 'message', 'That lecture does not exist.');
  end if;

  select id into v_session_id
    from public.attendance_sessions
   where guest_lecture_id = p_lecture_id and student_id = p_student_id;

  if v_session_id is null then
    return jsonb_build_object('ok', false, 'error', 'NOT_STARTED', 'message', 'Join the lecture first.');
  end if;

  select * into v_open
    from public.attendance_intervals
   where attendance_session_id = v_session_id and end_time is null
   for update;

  v_effective_end := coalesce(l.stopped_at, l.end_at);

  -- Client clock: recorded for audit, never compared against anything that decides
  -- attendance. A device five hours out earns exactly what a correct one earns.
  if p_client_clock is not null and abs(extract(epoch from (p_client_clock - now()))) > 300 then
    insert into public.verification_events (attendance_session_id, event_type, verification_method, status, reason, metadata)
    values (v_session_id, 'CLOCK_SKEW', p_verification_method, 'PASS',
            'Device clock differs from the server by more than five minutes',
            jsonb_build_object('client_clock', p_client_clock, 'server_time', now()));
  end if;

  if now() >= v_effective_end then
    if v_open.id is not null then
      perform public.ivb_close_interval(v_open.id, v_open.last_heartbeat_at, 'SESSION_END');
      insert into public.verification_events (attendance_session_id, event_type, status, reason)
      values (v_session_id, 'SESSION_END', 'PASS', 'Lecture window closed');
    end if;
    update public.attendance_sessions set is_final = true where id = v_session_id;
    return jsonb_build_object('ok', true, 'payload', public.ivb_attendance_payload(v_session_id));
  end if;

  if now() < l.start_at then
    return jsonb_build_object('ok', false, 'error', 'OUTSIDE_WINDOW', 'message', 'That lecture has not started yet.');
  end if;

  -- Write throttle. Only applies while everything is healthy: a beat that would change
  -- state (a failure, a lunch transition, a timeout) still falls through below.
  if v_open.id is not null
     and p_verification_status = 'PASS'
     and now() - v_open.last_heartbeat_at < interval '15 seconds'
     and not (l.lunch_start_at is not null and now() >= l.lunch_start_at and now() < l.lunch_end_at)
  then
    return jsonb_build_object('ok', true, 'throttled', true,
                              'payload', public.ivb_attendance_payload(v_session_id));
  end if;

  -- Lunch, BEFORE any failure handling: lunch never counts and lunch never penalises.
  v_in_lunch := l.lunch_start_at is not null and now() >= l.lunch_start_at and now() < l.lunch_end_at;

  if v_in_lunch then
    if v_open.id is not null then
      if v_open.start_time < l.lunch_start_at then
        perform public.ivb_close_interval(v_open.id, l.lunch_start_at, 'LUNCH_START');
        insert into public.verification_events (attendance_session_id, event_type, status, reason)
        values (v_session_id, 'LUNCH_START', 'PASS', 'Interval closed at the start of lunch');
      else
        update public.attendance_intervals set last_heartbeat_at = now() where id = v_open.id;
      end if;
    end if;
    update public.attendance_sessions set status = 'LUNCH_BREAK' where id = v_session_id;
    return jsonb_build_object('ok', true, 'payload', public.ivb_attendance_payload(v_session_id));
  end if;

  if p_verification_status <> 'PASS' then
    if v_open.id is not null then
      perform public.ivb_close_interval(v_open.id, v_open.last_heartbeat_at, 'VERIFICATION_LOST');
    end if;
    insert into public.verification_events (attendance_session_id, event_type, verification_method, status, reason)
    values (v_session_id, 'VERIFICATION_LOST', p_verification_method, 'FAIL', p_failure_reason);
    update public.attendance_sessions set status = 'PAUSED' where id = v_session_id;
    return jsonb_build_object('ok', true, 'payload', public.ivb_attendance_payload(v_session_id));
  end if;

  if v_open.id is not null then
    v_gap := extract(epoch from (now() - v_open.last_heartbeat_at));

    if v_gap <= v_grace then
      update public.attendance_intervals set last_heartbeat_at = now() where id = v_open.id;
    else
      perform public.ivb_close_interval(v_open.id, v_open.last_heartbeat_at, 'HEARTBEAT_TIMEOUT');
      insert into public.verification_events (attendance_session_id, event_type, verification_method, status, reason, metadata)
      values (v_session_id, 'HEARTBEAT_TIMEOUT', p_verification_method, 'PASS',
              'No heartbeat for longer than the grace window',
              jsonb_build_object('gap_seconds', round(v_gap)));
      insert into public.attendance_intervals (
        attendance_session_id, start_time, last_heartbeat_at,
        verification_method, verification_status, client_ip_hash, device_fingerprint_hash
      ) values (
        v_session_id, now(), now(), p_verification_method, 'PASS', p_client_ip_hash, p_device_fingerprint_hash);
    end if;
  else
    insert into public.attendance_intervals (
      attendance_session_id, start_time, last_heartbeat_at,
      verification_method, verification_status, client_ip_hash, device_fingerprint_hash
    ) values (
      v_session_id, now(), now(), p_verification_method, 'PASS', p_client_ip_hash, p_device_fingerprint_hash);

    insert into public.verification_events (attendance_session_id, event_type, verification_method, status)
    values (v_session_id, 'VERIFICATION_RESTORED', p_verification_method, 'PASS');
  end if;

  update public.attendance_sessions set status = 'COUNTING'
   where id = v_session_id and status in ('NOT_STARTED', 'PAUSED', 'LUNCH_BREAK');

  select max(occurred_at) into v_last_ok
    from public.verification_events
   where attendance_session_id = v_session_id and event_type = 'HEARTBEAT_OK';

  if v_last_ok is null or now() - v_last_ok > interval '5 minutes' then
    insert into public.verification_events (attendance_session_id, event_type, verification_method, status)
    values (v_session_id, 'HEARTBEAT_OK', p_verification_method, 'PASS');
  end if;

  return jsonb_build_object('ok', true, 'payload', public.ivb_attendance_payload(v_session_id));
end;
$$;

-- ---------------------------------------------------------------------------
-- The scheduled sweeper.
-- ---------------------------------------------------------------------------
create extension if not exists pg_cron with schema pg_catalog;

select cron.schedule(
  'ivb-sweep-stale-intervals',
  '* * * * *',                       -- every minute; pg_cron's finest granularity
  $$select public.ivb_sweep_stale_intervals()$$
);

-- ---------------------------------------------------------------------------
-- Locked down like everything else.
-- ---------------------------------------------------------------------------
revoke execute on function public.ivb_active_lecture(uuid) from public, anon, authenticated;
revoke execute on function public.ivb_student_history(uuid) from public, anon, authenticated;
grant execute on function public.ivb_active_lecture(uuid) to service_role;
grant execute on function public.ivb_student_history(uuid) to service_role;;
