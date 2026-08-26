-- IVB Smart Attendance — Migration 07
-- The attendance engine: punch-in, heartbeat, punch-out, status, sweeper.
--
-- WHY THIS IS SQL AND NOT TYPESCRIPT
-- ----------------------------------
-- Each of these runs as ONE function in ONE transaction, so:
--   * now() is Postgres's clock. There is no round trip in the middle for a drifting edge
--     node to distort, and no JavaScript Date that could ever reach a stored column.
--   * two concurrent punch-ins collide on the unique partial index rather than racing
--     through a read-then-write in application code.
--   * countable_seconds() is called from the one place it is defined.
--
-- The TypeScript layer above resolves WHO is asking and runs the verification chain. It
-- passes a PASS/FAIL verdict and never a duration, never a timestamp, never a total.

-- ---------------------------------------------------------------------------
-- Constants
-- ---------------------------------------------------------------------------
create or replace function public.ivb_grace_window_seconds()
returns int language sql immutable parallel safe set search_path = ''
as $$ select 90 $$;

comment on function public.ivb_grace_window_seconds() is
  '90s tolerates three missed 30s beats — a lift, a dead spot, a brief reconnect — without
   ever granting unearned time, because credit stops at last_heartbeat_at regardless.
   This value lives HERE and only here: it is never a parameter, so no caller can widen it.';

-- ---------------------------------------------------------------------------
-- ivb_sync_lecture — move a lecture through its state machine based on the server clock.
-- ---------------------------------------------------------------------------
create or replace function public.ivb_sync_lecture(p_lecture_id uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  l record;
  v_effective_end timestamptz;
  v_next text;
begin
  select * into l from public.guest_lectures where id = p_lecture_id for update;
  if not found or l.status = 'CANCELLED' then
    return;
  end if;

  v_effective_end := coalesce(l.stopped_at, l.end_at);

  if now() >= v_effective_end then
    v_next := 'COMPLETED';
  elsif now() < l.start_at then
    v_next := 'SCHEDULED';
  elsif l.lunch_start_at is not null
        and now() >= l.lunch_start_at
        and now() < l.lunch_end_at then
    v_next := 'LUNCH_BREAK';
  else
    v_next := 'ACTIVE';
  end if;

  if v_next <> l.status then
    update public.guest_lectures
       set status     = v_next,
           started_at = case when v_next = 'ACTIVE' and l.started_at is null then now() else l.started_at end
     where id = p_lecture_id;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- ivb_close_interval — the ONLY way an interval closes.
-- ---------------------------------------------------------------------------
create or replace function public.ivb_close_interval(
  p_interval_id uuid,
  p_at          timestamptz,
  p_reason      text
) returns void
language plpgsql
set search_path = ''
as $$
declare
  i record;
  v_end timestamptz;
begin
  select * into i from public.attendance_intervals where id = p_interval_id and end_time is null;
  if not found then
    return;
  end if;

  -- An interval that opened and immediately went silent would close exactly where it
  -- started, which the end_time > start_time constraint forbids. Nudging by a millisecond
  -- keeps the constraint and the append-only rule intact WITHOUT fabricating time:
  -- countable_seconds truncates to whole seconds, so this interval is still worth zero.
  v_end := greatest(p_at, i.start_time + interval '1 millisecond');

  -- Never credit past the last confirmed heartbeat. Even a caller that passed a later
  -- instant by mistake cannot buy time here.
  if p_reason <> 'PUNCH_OUT' then
    v_end := least(v_end, greatest(i.last_heartbeat_at, i.start_time + interval '1 millisecond'));
  end if;

  update public.attendance_intervals
     set end_time = v_end, closed_reason = p_reason
   where id = p_interval_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- ivb_attendance_payload — the authoritative status payload.
-- Recomputes from the intervals first, then reports. Every endpoint returns THIS.
-- ---------------------------------------------------------------------------
create or replace function public.ivb_attendance_payload(p_session_id uuid)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  s               record;
  l               record;
  v_faculty_name  text;
  v_effective_end timestamptz;
  v_required      int;
  v_open          record;
  v_pause_reason  text;
  v_intervals     jsonb;
begin
  perform public.recompute_attendance_session(p_session_id);

  select * into s from public.attendance_sessions where id = p_session_id;
  if not found then
    return null;
  end if;

  select * into l from public.guest_lectures where id = s.guest_lecture_id;
  select f.full_name into v_faculty_name from public.faculty f where f.id = l.faculty_id;

  v_effective_end := coalesce(l.stopped_at, l.end_at);
  v_required := ceil(
    public.countable_seconds(l.start_at, v_effective_end, l.lunch_start_at, l.lunch_end_at)
    * l.attendance_threshold / 100.0
  )::int;

  select * into v_open
    from public.attendance_intervals
   where attendance_session_id = p_session_id and end_time is null;

  -- Why is it paused? Read it back from the append-only event log rather than storing a
  -- mutable "reason" column that could drift from what actually happened.
  if s.status = 'PAUSED' then
    select reason into v_pause_reason
      from public.verification_events
     where attendance_session_id = p_session_id
       and status = 'FAIL'
     order by occurred_at desc
     limit 1;
  end if;

  -- Clamped spans, for drawing the timeline. Layout only.
  select coalesce(jsonb_agg(jsonb_build_object(
           'start_time',    greatest(i.start_time, l.start_at),
           'effective_end', least(coalesce(i.end_time, i.last_heartbeat_at), v_effective_end)
         ) order by i.start_time), '[]'::jsonb)
    into v_intervals
    from public.attendance_intervals i
   where i.attendance_session_id = p_session_id;

  return jsonb_build_object(
    'attendance_session_id',   s.id,
    'status',                  s.status,
    'verified_seconds',        s.verified_seconds,
    'countable_total_seconds', public.countable_seconds(l.start_at, v_effective_end, l.lunch_start_at, l.lunch_end_at),
    'percentage',              s.attendance_percentage,
    'required_seconds',        v_required,
    'remaining_seconds',       greatest(0, v_required - s.verified_seconds),
    'threshold_reached',       s.verified_seconds >= v_required,
    'result',                  s.result,
    'is_final',                s.is_final,
    'server_time',             now(),
    'interval_open',           v_open.id is not null,
    'last_heartbeat_at',       v_open.last_heartbeat_at,
    'pause_reason',            v_pause_reason,
    'lecture', jsonb_build_object(
      'id',                   l.id,
      'title',                l.title,
      'faculty_name',         v_faculty_name,
      'start_at',             l.start_at,
      'end_at',               l.end_at,
      'effective_end',        v_effective_end,
      'lunch_start_at',       l.lunch_start_at,
      'lunch_end_at',         l.lunch_end_at,
      'attendance_threshold', l.attendance_threshold,
      'status',               l.status
    ),
    'intervals', v_intervals
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- ivb_punch_in
-- ---------------------------------------------------------------------------
create or replace function public.ivb_punch_in(
  p_student_id              uuid,
  p_lecture_id              uuid,
  p_verification_method     text,
  p_client_ip_hash          text,
  p_device_fingerprint_hash text
) returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  l               record;
  v_effective_end timestamptz;
  v_session_id    uuid;
  v_open_id       uuid;
  v_in_lunch      boolean;
begin
  perform public.ivb_sync_lecture(p_lecture_id);

  select * into l from public.guest_lectures where id = p_lecture_id;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'NO_SUCH_LECTURE', 'message', 'That lecture does not exist.');
  end if;

  v_effective_end := coalesce(l.stopped_at, l.end_at);

  if l.status = 'CANCELLED' then
    return jsonb_build_object('ok', false, 'error', 'LECTURE_CANCELLED', 'message', 'That lecture was cancelled.');
  end if;
  if now() < l.start_at or now() >= v_effective_end then
    return jsonb_build_object('ok', false, 'error', 'OUTSIDE_WINDOW', 'message', 'That lecture is not running right now.');
  end if;

  -- Exactly one attendance_session per (student, lecture), enforced by a unique
  -- constraint. ON CONFLICT makes a repeated punch-in idempotent at this level so the
  -- 409 below is about the OPEN INTERVAL, which is the thing that actually matters.
  insert into public.attendance_sessions (guest_lecture_id, student_id, status, started_at)
  values (p_lecture_id, p_student_id, 'NOT_STARTED', now())
  on conflict (guest_lecture_id, student_id) do update
    set started_at = coalesce(public.attendance_sessions.started_at, now())
  returning id into v_session_id;

  select id into v_open_id
    from public.attendance_intervals
   where attendance_session_id = v_session_id and end_time is null;

  if v_open_id is not null then
    return jsonb_build_object(
      'ok', false, 'error', 'ALREADY_OPEN',
      'message', 'You are already being counted for this lecture.',
      'payload', public.ivb_attendance_payload(v_session_id));
  end if;

  v_in_lunch := l.lunch_start_at is not null and now() >= l.lunch_start_at and now() < l.lunch_end_at;

  if v_in_lunch then
    -- No interval is opened inside lunch: there is no time to earn there. The student is
    -- not penalised and does not have to punch in again — the heartbeat opens one the
    -- moment lunch ends.
    update public.attendance_sessions set status = 'LUNCH_BREAK' where id = v_session_id;

    insert into public.verification_events (attendance_session_id, event_type, verification_method, status, reason)
    values (v_session_id, 'LUNCH_START', p_verification_method, 'PASS', 'Punched in during lunch');
  else
    insert into public.attendance_intervals (
      attendance_session_id, start_time, last_heartbeat_at,
      verification_method, verification_status, client_ip_hash, device_fingerprint_hash
    ) values (
      v_session_id, now(), now(),
      p_verification_method, 'PASS', p_client_ip_hash, p_device_fingerprint_hash
    );

    -- Punching in does not make a student present. Only crossing the threshold does.
    update public.attendance_sessions set status = 'COUNTING' where id = v_session_id;

    insert into public.verification_events (attendance_session_id, event_type, verification_method, status)
    values (v_session_id, 'PUNCH_IN', p_verification_method, 'PASS');
  end if;

  return jsonb_build_object('ok', true, 'payload', public.ivb_attendance_payload(v_session_id));
end;
$$;

-- ---------------------------------------------------------------------------
-- ivb_heartbeat — implements the protocol step for step.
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
  l                record;
  v_effective_end  timestamptz;
  v_session_id     uuid;
  v_open           record;
  v_in_lunch       boolean;
  v_gap            numeric;
  v_grace          int := public.ivb_grace_window_seconds();
  v_last_ok        timestamptz;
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

  -- The client's own clock reading is stored for AUDIT ONLY. It is never compared against
  -- anything that decides attendance; a device five hours out earns exactly what a
  -- correct one earns.
  if p_client_clock is not null and abs(extract(epoch from (p_client_clock - now()))) > 300 then
    insert into public.verification_events (attendance_session_id, event_type, verification_method, status, reason, metadata)
    values (v_session_id, 'CLOCK_SKEW', p_verification_method, 'PASS',
            'Device clock differs from the server by more than five minutes',
            jsonb_build_object('client_clock', p_client_clock, 'server_time', now()));
  end if;

  -- ---- Outside the window: finalise and stop ----------------------------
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

  -- ---- Step 5: lunch, BEFORE any failure handling -----------------------
  -- Lunch never counts, and lunch never penalises. A verification failure during lunch is
  -- not a failure the student can be charged for, because there is nothing to charge.
  v_in_lunch := l.lunch_start_at is not null and now() >= l.lunch_start_at and now() < l.lunch_end_at;

  if v_in_lunch then
    if v_open.id is not null then
      if v_open.start_time < l.lunch_start_at then
        perform public.ivb_close_interval(v_open.id, l.lunch_start_at, 'LUNCH_START');
        insert into public.verification_events (attendance_session_id, event_type, status, reason)
        values (v_session_id, 'LUNCH_START', 'PASS', 'Interval closed at the start of lunch');
      else
        -- Opened inside lunch already: it is worth zero either way. Keep it alive so the
        -- student does not have to punch in again when lunch ends.
        update public.attendance_intervals set last_heartbeat_at = now() where id = v_open.id;
      end if;
    end if;

    update public.attendance_sessions set status = 'LUNCH_BREAK' where id = v_session_id;
    return jsonb_build_object('ok', true, 'payload', public.ivb_attendance_payload(v_session_id));
  end if;

  -- ---- Step 6: verification failed --------------------------------------
  if p_verification_status <> 'PASS' then
    if v_open.id is not null then
      -- Closed at the LAST CONFIRMED HEARTBEAT, never at now(). The unverified gap is lost;
      -- everything earned before it is untouched.
      perform public.ivb_close_interval(v_open.id, v_open.last_heartbeat_at, 'VERIFICATION_LOST');
    end if;

    insert into public.verification_events (attendance_session_id, event_type, verification_method, status, reason)
    values (v_session_id, 'VERIFICATION_LOST', p_verification_method, 'FAIL', p_failure_reason);

    update public.attendance_sessions set status = 'PAUSED' where id = v_session_id;
    return jsonb_build_object('ok', true, 'payload', public.ivb_attendance_payload(v_session_id));
  end if;

  -- ---- Steps 7-9: verification passed -----------------------------------
  if v_open.id is not null then
    v_gap := extract(epoch from (now() - v_open.last_heartbeat_at));

    if v_gap <= v_grace then
      -- Step 7: still inside grace. Extend. Time accrues.
      update public.attendance_intervals set last_heartbeat_at = now() where id = v_open.id;
    else
      -- Step 8: beyond grace. Close at last_heartbeat_at and open a fresh interval at now.
      -- Exactly the gap is lost and no earlier time is touched.
      perform public.ivb_close_interval(v_open.id, v_open.last_heartbeat_at, 'HEARTBEAT_TIMEOUT');

      insert into public.verification_events (attendance_session_id, event_type, verification_method, status, reason, metadata)
      values (v_session_id, 'HEARTBEAT_TIMEOUT', p_verification_method, 'PASS',
              'No heartbeat for longer than the grace window',
              jsonb_build_object('gap_seconds', round(v_gap)));

      insert into public.attendance_intervals (
        attendance_session_id, start_time, last_heartbeat_at,
        verification_method, verification_status, client_ip_hash, device_fingerprint_hash
      ) values (
        v_session_id, now(), now(),
        p_verification_method, 'PASS', p_client_ip_hash, p_device_fingerprint_hash
      );
    end if;
  else
    -- Step 9: nothing open — resume (or start after lunch).
    insert into public.attendance_intervals (
      attendance_session_id, start_time, last_heartbeat_at,
      verification_method, verification_status, client_ip_hash, device_fingerprint_hash
    ) values (
      v_session_id, now(), now(),
      p_verification_method, 'PASS', p_client_ip_hash, p_device_fingerprint_hash
    );

    insert into public.verification_events (attendance_session_id, event_type, verification_method, status)
    values (v_session_id, 'VERIFICATION_RESTORED', p_verification_method, 'PASS');
  end if;

  update public.attendance_sessions set status = 'COUNTING'
   where id = v_session_id and status in ('NOT_STARTED', 'PAUSED', 'LUNCH_BREAK');

  -- HEARTBEAT_OK is high-volume: ~720 beats per student per lecture day. Sampled to one
  -- every five minutes so the audit trail stays readable and the table stays small.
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
-- ivb_punch_out — the only close that happens at now(), because the request IS the proof.
-- ---------------------------------------------------------------------------
create or replace function public.ivb_punch_out(p_student_id uuid, p_lecture_id uuid)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_session_id uuid;
  v_open       record;
begin
  perform public.ivb_sync_lecture(p_lecture_id);

  select id into v_session_id
    from public.attendance_sessions
   where guest_lecture_id = p_lecture_id and student_id = p_student_id;

  if v_session_id is null then
    return jsonb_build_object('ok', false, 'error', 'NOT_STARTED', 'message', 'You have not joined this lecture.');
  end if;

  select * into v_open
    from public.attendance_intervals
   where attendance_session_id = v_session_id and end_time is null
   for update;

  if v_open.id is not null then
    perform public.ivb_close_interval(v_open.id, now(), 'PUNCH_OUT');
  end if;

  insert into public.verification_events (attendance_session_id, event_type, status)
  values (v_session_id, 'PUNCH_OUT', 'PASS');

  return jsonb_build_object('ok', true, 'payload', public.ivb_attendance_payload(v_session_id));
end;
$$;

-- ---------------------------------------------------------------------------
-- ivb_attendance_status — read the authoritative state without touching an interval.
-- ---------------------------------------------------------------------------
create or replace function public.ivb_attendance_status(p_student_id uuid, p_lecture_id uuid)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_session_id uuid;
begin
  perform public.ivb_sync_lecture(p_lecture_id);

  select id into v_session_id
    from public.attendance_sessions
   where guest_lecture_id = p_lecture_id and student_id = p_student_id;

  if v_session_id is null then
    return jsonb_build_object('ok', false, 'error', 'NOT_STARTED', 'message', 'You have not joined this lecture.');
  end if;

  -- This refreshes the CACHED totals but never opens, closes or extends an interval, so
  -- calling it on page load or reconnect cannot change what a student earned.
  return jsonb_build_object('ok', true, 'payload', public.ivb_attendance_payload(v_session_id));
end;
$$;

-- ---------------------------------------------------------------------------
-- ivb_sweep_stale_intervals — runs every 60s.
--
-- For clean state and an honest live faculty view. It is NOT load-bearing for
-- correctness: credit already stops at last_heartbeat_at, so a stale open interval could
-- never over-credit even if the sweeper never ran.
-- ---------------------------------------------------------------------------
create or replace function public.ivb_sweep_stale_intervals()
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  r          record;
  v_closed   int := 0;
  v_finalised int := 0;
begin
  -- 1. Close intervals the server has stopped hearing from.
  for r in
    select i.id, i.last_heartbeat_at, i.attendance_session_id
      from public.attendance_intervals i
     where i.end_time is null
       and i.last_heartbeat_at < now() - make_interval(secs => public.ivb_grace_window_seconds())
  loop
    perform public.ivb_close_interval(r.id, r.last_heartbeat_at, 'SWEEPER');
    perform public.recompute_attendance_session(r.attendance_session_id);
    v_closed := v_closed + 1;
  end loop;

  -- 2. Finalise every session of every lecture that has reached its effective end.
  for r in
    select s.id as session_id, i.id as interval_id, i.last_heartbeat_at
      from public.attendance_sessions s
      join public.guest_lectures l on l.id = s.guest_lecture_id
      left join public.attendance_intervals i
             on i.attendance_session_id = s.id and i.end_time is null
     where s.is_final = false
       and l.status <> 'CANCELLED'
       and now() >= coalesce(l.stopped_at, l.end_at)
  loop
    if r.interval_id is not null then
      perform public.ivb_close_interval(r.interval_id, r.last_heartbeat_at, 'SESSION_END');
    end if;

    update public.attendance_sessions set is_final = true where id = r.session_id;
    perform public.recompute_attendance_session(r.session_id);
    v_finalised := v_finalised + 1;
  end loop;

  -- 3. Keep lecture statuses honest even for lectures nobody is polling.
  update public.guest_lectures
     set status = 'COMPLETED'
   where status in ('SCHEDULED', 'ACTIVE', 'LUNCH_BREAK')
     and now() >= coalesce(stopped_at, end_at);

  return jsonb_build_object('closed', v_closed, 'finalised', v_finalised);
end;
$$;

-- ---------------------------------------------------------------------------
-- Nothing here is reachable from a browser.
-- ---------------------------------------------------------------------------
do $$
declare fn text;
begin
  foreach fn in array array[
    'public.ivb_grace_window_seconds()',
    'public.ivb_sync_lecture(uuid)',
    'public.ivb_close_interval(uuid, timestamptz, text)',
    'public.ivb_attendance_payload(uuid)',
    'public.ivb_punch_in(uuid, uuid, text, text, text)',
    'public.ivb_heartbeat(uuid, uuid, text, text, text, text, text, timestamptz)',
    'public.ivb_punch_out(uuid, uuid)',
    'public.ivb_attendance_status(uuid, uuid)',
    'public.ivb_sweep_stale_intervals()'
  ] loop
    execute format('revoke execute on function %s from public, anon, authenticated', fn);
    execute format('grant execute on function %s to service_role', fn);
  end loop;
end;
$$;;
