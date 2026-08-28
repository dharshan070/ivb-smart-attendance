-- IVB Smart Attendance — Migration 43
-- What is coming, so a student knows before it starts.
--
-- ivb_active_lecture answers "is one running RIGHT NOW". A lecture added on Monday for
-- Thursday was invisible until the moment it began, which is the wrong way round: the whole
-- point of telling students in advance is that they turn up.
--
-- Read-only, and it establishes nothing. A student seeing a lecture in this list has not
-- joined it, cannot join it before start_at, and earns nothing by looking. The engine is
-- untouched.

create or replace function public.ivb_upcoming_lectures(p_student_id uuid)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
begin
  if not exists (select 1 from public.students
                  where id = p_student_id and status = 'active') then
    -- Same shape, empty. An inactive student is not told what they are missing.
    return jsonb_build_object('lectures', '[]'::jsonb);
  end if;

  return jsonb_build_object('lectures', coalesce((
    select jsonb_agg(jsonb_build_object(
             'id',                      g.id,
             'title',                   g.title,
             'description',             g.description,
             'faculty_name',            f.full_name,
             'start_at',                g.start_at,
             'end_at',                  g.end_at,
             'lunch_start_at',          g.lunch_start_at,
             'lunch_end_at',            g.lunch_end_at,
             'status',                  g.status,
             'attendance_threshold',    g.attendance_threshold,
             'require_face_verification',    g.require_face_verification,
             'require_network_verification', g.require_network_verification,
             'countable_total_seconds', public.countable_seconds(
                                          g.start_at, g.end_at,
                                          g.lunch_start_at, g.lunch_end_at),
             -- Derived here rather than in the browser, like every other number.
             'required_seconds',        ceil(public.countable_seconds(
                                          g.start_at, g.end_at,
                                          g.lunch_start_at, g.lunch_end_at)
                                          * g.attendance_threshold / 100.0),
             'starts_in_seconds',       greatest(0, extract(epoch from (g.start_at - now()))::bigint),
             -- Has this student already joined? Lets the screen say "you are in this one"
             -- without a second round trip.
             'joined',                  exists (select 1 from public.attendance_sessions a
                                                 where a.guest_lecture_id = g.id
                                                   and a.student_id = p_student_id)
           ) order by g.start_at)
      from public.guest_lectures g
      left join public.faculty f on f.id = g.faculty_id
     where g.status in ('SCHEDULED', 'ACTIVE', 'LUNCH_BREAK')
       and g.stopped_at is null
       -- A fortnight ahead. Far enough to plan around, near enough that the list stays a
       -- list rather than a timetable nobody reads.
       and g.start_at < now() + interval '14 days'
       and g.end_at   > now()
  ), '[]'::jsonb));
end;
$$;

comment on function public.ivb_upcoming_lectures(uuid) is
  'Lectures a student can see coming, for the next fortnight. Read-only: seeing one is not
   joining one, and nothing here credits any time.';

revoke execute on function public.ivb_upcoming_lectures(uuid) from public, anon, authenticated;
grant execute on function public.ivb_upcoming_lectures(uuid) to service_role;;
