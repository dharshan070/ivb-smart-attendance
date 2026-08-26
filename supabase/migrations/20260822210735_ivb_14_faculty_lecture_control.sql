-- IVB Smart Attendance — Migration 14
-- Faculty control of a lecture: start, stop, and the register.
--
-- Ownership is enforced HERE as well as in the route. A faculty member reaches their own
-- lectures; anything wider requires MANAGE_ALL_LECTURES, resolved fresh on this call. Put
-- the rule where the mutation happens and no future route can forget it.

-- ---------------------------------------------------------------------------
-- ivb_may_manage_lecture — one definition of "is this yours?"
-- ---------------------------------------------------------------------------
create or replace function public.ivb_may_manage_lecture(p_actor_id uuid, p_lecture_id uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select 1
      from public.guest_lectures l
      join public.faculty f on f.id = p_actor_id and f.status = 'active'
     where l.id = p_lecture_id
       and (
         l.faculty_id = p_actor_id
         or f.base_role = 'admin'
         or 'MANAGE_ALL_LECTURES' = any (public.resolve_capabilities(p_actor_id))
       )
  );
$$;

comment on function public.ivb_may_manage_lecture(uuid, uuid) is
  'Own lecture, base-role admin, or a live MANAGE_ALL_LECTURES grant. Because the grant is
   resolved on every call, revoking it locks the teacher out of other people''s lectures on
   their very next request.';

-- ---------------------------------------------------------------------------
-- ivb_start_lecture
-- ---------------------------------------------------------------------------
create or replace function public.ivb_start_lecture(p_actor_id uuid, p_lecture_id uuid)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  l record;
begin
  if not public.ivb_may_manage_lecture(p_actor_id, p_lecture_id) then
    return jsonb_build_object('ok', false, 'error', 'FORBIDDEN',
      'message', 'That is not your lecture.');
  end if;

  select * into l from public.guest_lectures where id = p_lecture_id for update;

  if l.status = 'CANCELLED' then
    return jsonb_build_object('ok', false, 'error', 'CANCELLED', 'message', 'That lecture was cancelled.');
  end if;
  if l.stopped_at is not null then
    return jsonb_build_object('ok', false, 'error', 'ALREADY_STOPPED',
      'message', 'That lecture has already been stopped. Attendance is final.');
  end if;
  if now() < l.start_at then
    -- Flipping the status early would be cosmetic: the engine credits nothing before
    -- start_at regardless, so saying "started" would be a claim the numbers contradict.
    return jsonb_build_object('ok', false, 'error', 'TOO_EARLY',
      'message', 'This lecture cannot start before its scheduled start time.');
  end if;
  if now() >= l.end_at then
    return jsonb_build_object('ok', false, 'error', 'TOO_LATE',
      'message', 'This lecture''s window has already closed.');
  end if;

  update public.guest_lectures
     set status     = case
                        when l.lunch_start_at is not null
                             and now() >= l.lunch_start_at and now() < l.lunch_end_at
                        then 'LUNCH_BREAK' else 'ACTIVE'
                      end,
         started_at = coalesce(l.started_at, now())
   where id = p_lecture_id;

  insert into public.audit_logs (actor_type, actor_id, action, entity_type, entity_id, before, after)
  values ('faculty', p_actor_id, 'LECTURE_STARTED', 'guest_lecture', p_lecture_id,
          jsonb_build_object('status', l.status),
          jsonb_build_object('status', 'ACTIVE', 'started_at', now()));

  return jsonb_build_object('ok', true);
end;
$$;

-- ---------------------------------------------------------------------------
-- ivb_stop_lecture
--
-- Stopping moves effective_end, which SHRINKS the denominator. That is the whole point:
-- nobody is punished for a lecture that was cut short.
-- ---------------------------------------------------------------------------
create or replace function public.ivb_stop_lecture(p_actor_id uuid, p_lecture_id uuid)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  l          record;
  r          record;
  v_stop     timestamptz;
  v_sessions int := 0;
begin
  if not public.ivb_may_manage_lecture(p_actor_id, p_lecture_id) then
    return jsonb_build_object('ok', false, 'error', 'FORBIDDEN',
      'message', 'That is not your lecture.');
  end if;

  select * into l from public.guest_lectures where id = p_lecture_id for update;

  if l.stopped_at is not null then
    return jsonb_build_object('ok', false, 'error', 'ALREADY_STOPPED',
      'message', 'That lecture has already been stopped.');
  end if;

  -- Clamped to end_at. A LATE stop must never push effective_end past the scheduled end,
  -- because that would inflate the denominator and retroactively fail the whole hall.
  v_stop := least(now(), l.end_at);

  update public.guest_lectures
     set stopped_at = v_stop, status = 'COMPLETED'
   where id = p_lecture_id;

  -- Close everything still open, at its last confirmed heartbeat, then finalise.
  for r in
    select s.id as session_id, i.id as interval_id, i.last_heartbeat_at
      from public.attendance_sessions s
      left join public.attendance_intervals i
             on i.attendance_session_id = s.id and i.end_time is null
     where s.guest_lecture_id = p_lecture_id
  loop
    if r.interval_id is not null then
      perform public.ivb_close_interval(r.interval_id, r.last_heartbeat_at, 'SESSION_END');
    end if;

    update public.attendance_sessions set is_final = true where id = r.session_id;
    perform public.recompute_attendance_session(r.session_id);

    insert into public.verification_events (attendance_session_id, event_type, status, reason)
    values (r.session_id, 'SESSION_END', 'PASS', 'Faculty stopped the lecture');

    v_sessions := v_sessions + 1;
  end loop;

  insert into public.audit_logs (actor_type, actor_id, action, entity_type, entity_id, before, after)
  values ('faculty', p_actor_id, 'LECTURE_STOPPED', 'guest_lecture', p_lecture_id,
          jsonb_build_object('status', l.status, 'stopped_at', null),
          jsonb_build_object('status', 'COMPLETED', 'stopped_at', v_stop,
                             'sessions_finalised', v_sessions));

  return jsonb_build_object('ok', true, 'stopped_at', v_stop, 'sessions_finalised', v_sessions);
end;
$$;

-- ---------------------------------------------------------------------------
-- ivb_lecture_register — the live view and the final register are the same query.
--
-- One source for both means the number a teacher watches at 14:00 and the number in the
-- exported CSV cannot disagree.
-- ---------------------------------------------------------------------------
create or replace function public.ivb_lecture_register(p_actor_id uuid, p_lecture_id uuid)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  l               record;
  v_faculty       text;
  v_effective_end timestamptz;
  v_total         int;
  v_required      int;
  v_rows          jsonb;
begin
  if not public.ivb_may_manage_lecture(p_actor_id, p_lecture_id)
     and not ('VIEW_ALL_REPORTS' = any (public.resolve_capabilities(p_actor_id)))
  then
    return jsonb_build_object('ok', false, 'error', 'FORBIDDEN',
      'message', 'That is not your lecture.');
  end if;

  select * into l from public.guest_lectures where id = p_lecture_id;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'NO_SUCH_LECTURE', 'message', 'No such lecture.');
  end if;

  select f.full_name into v_faculty from public.faculty f where f.id = l.faculty_id;

  v_effective_end := coalesce(l.stopped_at, l.end_at);
  v_total    := public.countable_seconds(l.start_at, v_effective_end, l.lunch_start_at, l.lunch_end_at);
  v_required := ceil(v_total * l.attendance_threshold / 100.0)::int;

  -- Only students who actually have a record for this lecture.
  --
  -- NOTE: the specification's schema has no enrolment or audience link on guest_lectures,
  -- so there is no roster to show "did not join" rows against. When an audience model
  -- exists, this is where the left join belongs.
  select coalesce(jsonb_agg(row order by row->>'roll_number'), '[]'::jsonb)
    into v_rows
  from (
    select jsonb_build_object(
             'attendance_session_id', s.id,
             'student_id',            st.id,
             'roll_number',           st.roll_number,
             'full_name',             st.full_name,
             'class_name',            st.class_name,
             'status',                s.status,
             'verified_seconds',      s.verified_seconds,
             'percentage',            s.attendance_percentage,
             'result',                s.result,
             'is_final',              s.is_final,
             'last_heartbeat_at',     open_i.last_heartbeat_at,
             'heartbeat_age_seconds',
               case when open_i.last_heartbeat_at is null then null
                    else floor(extract(epoch from (now() - open_i.last_heartbeat_at)))::int end,
             'interval_open',         open_i.id is not null
           ) as row
      from public.attendance_sessions s
      join public.students st on st.id = s.student_id
      left join public.attendance_intervals open_i
             on open_i.attendance_session_id = s.id and open_i.end_time is null
     where s.guest_lecture_id = p_lecture_id
  ) rows;

  return jsonb_build_object(
    'ok', true,
    'lecture', jsonb_build_object(
      'id',                      l.id,
      'title',                   l.title,
      'description',             l.description,
      'faculty_name',            v_faculty,
      'faculty_id',              l.faculty_id,
      'start_at',                l.start_at,
      'end_at',                  l.end_at,
      'effective_end',           v_effective_end,
      'stopped_at',              l.stopped_at,
      'lunch_start_at',          l.lunch_start_at,
      'lunch_end_at',            l.lunch_end_at,
      'attendance_threshold',    l.attendance_threshold,
      'status',                  l.status,
      'countable_total_seconds', v_total,
      'required_seconds',        v_required
    ),
    'students', v_rows,
    'summary', jsonb_build_object(
      'joined',  jsonb_array_length(v_rows),
      'present', (select count(*) from jsonb_array_elements(v_rows) e where e->>'result' = 'PRESENT'),
      'absent',  (select count(*) from jsonb_array_elements(v_rows) e where e->>'result' = 'ABSENT'),
      'counting',(select count(*) from jsonb_array_elements(v_rows) e where e->>'status' in ('COUNTING','THRESHOLD_REACHED')),
      'paused',  (select count(*) from jsonb_array_elements(v_rows) e where e->>'status' = 'PAUSED')
    ),
    'server_time', now()
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- ivb_faculty_lectures — the list behind /faculty.
-- ---------------------------------------------------------------------------
create or replace function public.ivb_faculty_lectures(p_actor_id uuid)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  v_all boolean;
begin
  select f.base_role = 'admin'
         or 'MANAGE_ALL_LECTURES' = any (public.resolve_capabilities(p_actor_id))
    into v_all
    from public.faculty f where f.id = p_actor_id;

  return jsonb_build_object(
    'sees_all', coalesce(v_all, false),
    'lectures', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id',                      l.id,
               'title',                   l.title,
               'faculty_id',              l.faculty_id,
               'faculty_name',            f2.full_name,
               'is_mine',                 l.faculty_id = p_actor_id,
               'start_at',                l.start_at,
               'end_at',                  l.end_at,
               'stopped_at',              l.stopped_at,
               'status',                  l.status,
               'attendance_threshold',    l.attendance_threshold,
               'countable_total_seconds', public.countable_seconds(
                                            l.start_at, coalesce(l.stopped_at, l.end_at),
                                            l.lunch_start_at, l.lunch_end_at),
               'joined', (select count(*) from public.attendance_sessions s
                           where s.guest_lecture_id = l.id)
             ) order by l.start_at desc)
        from public.guest_lectures l
        left join public.faculty f2 on f2.id = l.faculty_id
       where coalesce(v_all, false) or l.faculty_id = p_actor_id
    ), '[]'::jsonb)
  );
end;
$$;

-- ---------------------------------------------------------------------------
revoke execute on function public.ivb_may_manage_lecture(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.ivb_start_lecture(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.ivb_stop_lecture(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.ivb_lecture_register(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.ivb_faculty_lectures(uuid) from public, anon, authenticated;

grant execute on function public.ivb_may_manage_lecture(uuid, uuid) to service_role;
grant execute on function public.ivb_start_lecture(uuid, uuid) to service_role;
grant execute on function public.ivb_stop_lecture(uuid, uuid) to service_role;
grant execute on function public.ivb_lecture_register(uuid, uuid) to service_role;
grant execute on function public.ivb_faculty_lectures(uuid) to service_role;;
