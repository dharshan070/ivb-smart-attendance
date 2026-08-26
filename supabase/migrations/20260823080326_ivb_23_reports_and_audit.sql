-- IVB Smart Attendance — Migration 23
-- Cross-lecture reporting, and the audit log viewer.

-- ---------------------------------------------------------------------------
-- Reports
-- ---------------------------------------------------------------------------
create or replace function public.ivb_may_view_all_reports(p_actor_id uuid)
returns boolean
language sql stable set search_path = ''
as $$
  select exists (
    select 1 from public.faculty f
     where f.id = p_actor_id and f.status = 'active'
       and (f.base_role = 'admin' or 'VIEW_ALL_REPORTS' = any (public.resolve_capabilities(p_actor_id)))
  );
$$;

/**
 * Attendance across every lecture in a window.
 *
 * The per-student figure is weighted BY SECONDS, not by lecture count: total verified time
 * over total countable time. Averaging per-lecture percentages would let a two-hour seminar
 * outweigh a seven-hour day, and a student who skipped the long one would look better than
 * one who sat through it.
 */
create or replace function public.ivb_attendance_report(
  p_actor_id uuid,
  p_from     timestamptz default null,
  p_to       timestamptz default null,
  p_class    text        default null
) returns jsonb
language plpgsql stable set search_path = ''
as $$
declare
  v_class text := nullif(btrim(coalesce(p_class, '')), '');
begin
  if not public.ivb_may_view_all_reports(p_actor_id) then
    return jsonb_build_object('ok', false, 'error', 'FORBIDDEN',
      'message', 'You do not have access to attendance reports.');
  end if;

  return jsonb_build_object(
    'ok', true,
    'may_export', (select exists (
        select 1 from public.faculty f
         where f.id = p_actor_id and f.status = 'active'
           and (f.base_role = 'admin'
                or 'EXPORT_ATTENDANCE' = any (public.resolve_capabilities(p_actor_id))))),
    'classes', coalesce((
      select jsonb_agg(distinct s.class_name)
        from public.students s where s.class_name is not null), '[]'::jsonb),

    -- ---- By lecture ----
    'lectures', coalesce((
      select jsonb_agg(row order by row->>'start_at' desc) from (
        select jsonb_build_object(
                 'id',                      l.id,
                 'title',                   l.title,
                 'faculty_name',            f.full_name,
                 'start_at',                l.start_at,
                 'end_at',                  l.end_at,
                 'status',                  l.status,
                 'stopped_early',           l.stopped_at is not null,
                 'attendance_threshold',    l.attendance_threshold,
                 'countable_total_seconds', public.countable_seconds(
                                              l.start_at, coalesce(l.stopped_at, l.end_at),
                                              l.lunch_start_at, l.lunch_end_at),
                 'joined',  (select count(*) from public.attendance_sessions s
                              where s.guest_lecture_id = l.id),
                 'present', (select count(*) from public.attendance_sessions s
                              where s.guest_lecture_id = l.id and s.result = 'PRESENT'),
                 'absent',  (select count(*) from public.attendance_sessions s
                              where s.guest_lecture_id = l.id and s.result = 'ABSENT'),
                 'finalised', (select count(*) from public.attendance_sessions s
                                where s.guest_lecture_id = l.id and s.is_final)
               ) as row
          from public.guest_lectures l
          left join public.faculty f on f.id = l.faculty_id
         where l.status <> 'CANCELLED'
           and (p_from is null or l.start_at >= p_from)
           and (p_to   is null or l.start_at <= p_to)
         order by l.start_at desc
         limit 200
      ) rows), '[]'::jsonb),

    -- ---- By student ----
    'students', coalesce((
      select jsonb_agg(row order by (row->>'percentage')::numeric asc) from (
        select jsonb_build_object(
                 'student_id',   st.id,
                 'roll_number',  st.roll_number,
                 'full_name',    st.full_name,
                 'class_name',   st.class_name,
                 'lectures',     count(*),
                 'present',      count(*) filter (where s.result = 'PRESENT'),
                 'absent',       count(*) filter (where s.result = 'ABSENT'),
                 'verified_seconds',  sum(s.verified_seconds),
                 'countable_seconds', sum(public.countable_seconds(
                                        l.start_at, coalesce(l.stopped_at, l.end_at),
                                        l.lunch_start_at, l.lunch_end_at)),
                 'percentage',   coalesce(round(
                                   sum(s.verified_seconds)::numeric
                                   / nullif(sum(public.countable_seconds(
                                       l.start_at, coalesce(l.stopped_at, l.end_at),
                                       l.lunch_start_at, l.lunch_end_at)), 0) * 100, 2), 0)
               ) as row
          from public.attendance_sessions s
          join public.students st on st.id = s.student_id
          join public.guest_lectures l on l.id = s.guest_lecture_id
         where s.is_final
           and l.status <> 'CANCELLED'
           and (p_from  is null or l.start_at >= p_from)
           and (p_to    is null or l.start_at <= p_to)
           and (v_class is null or st.class_name = v_class)
         group by st.id, st.roll_number, st.full_name, st.class_name
         limit 500
      ) rows), '[]'::jsonb),

    'generated_at', now()
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Audit log
-- ---------------------------------------------------------------------------
create or replace function public.ivb_may_view_audit(p_actor_id uuid)
returns boolean
language sql stable set search_path = ''
as $$
  select exists (
    select 1 from public.faculty f
     where f.id = p_actor_id and f.status = 'active'
       and (f.base_role = 'admin' or 'VIEW_AUDIT_LOGS' = any (public.resolve_capabilities(p_actor_id)))
  );
$$;

create or replace function public.ivb_audit_log(
  p_actor_id uuid,
  p_action   text default null,
  p_limit    int  default 100,
  p_offset   int  default 0
) returns jsonb
language plpgsql stable set search_path = ''
as $$
declare
  v_action text := nullif(btrim(coalesce(p_action, '')), '');
begin
  if not public.ivb_may_view_audit(p_actor_id) then
    return jsonb_build_object('ok', false, 'error', 'FORBIDDEN',
      'message', 'You do not have access to the audit log.');
  end if;

  return jsonb_build_object(
    'ok', true,
    'total', (select count(*) from public.audit_logs a
               where v_action is null or a.action = v_action),
    -- The distinct actions actually present, so the filter offers what exists rather than a
    -- hardcoded list that drifts as the system grows.
    'actions', coalesce((select jsonb_agg(distinct a.action order by a.action)
                           from public.audit_logs a), '[]'::jsonb),
    'entries', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id',          a.id,
               'action',      a.action,
               'actor_type',  a.actor_type,
               -- Resolved to a name so the log reads like a sentence rather than a list of
               -- UUIDs. An actor whose record was since removed shows as unknown, not blank.
               'actor_name',  coalesce(f.full_name, st.full_name,
                                       case when a.actor_id is null then 'system' else 'unknown' end),
               'entity_type', a.entity_type,
               'entity_id',   a.entity_id,
               'before',      a.before,
               'after',       a.after,
               'occurred_at', a.occurred_at
             ) order by a.occurred_at desc)
        from (
          select * from public.audit_logs a2
           where v_action is null or a2.action = v_action
           order by a2.occurred_at desc
           limit greatest(1, least(p_limit, 500)) offset greatest(0, p_offset)
        ) a
        left join public.faculty  f  on a.actor_type = 'faculty' and f.id  = a.actor_id
        left join public.students st on a.actor_type = 'student' and st.id = a.actor_id
    ), '[]'::jsonb)
  );
end;
$$;

-- ---------------------------------------------------------------------------
do $$
declare fn text;
begin
  foreach fn in array array[
    'public.ivb_may_view_all_reports(uuid)',
    'public.ivb_attendance_report(uuid, timestamptz, timestamptz, text)',
    'public.ivb_may_view_audit(uuid)',
    'public.ivb_audit_log(uuid, text, int, int)'
  ] loop
    execute format('revoke execute on function %s from public, anon, authenticated', fn);
    execute format('grant execute on function %s to service_role', fn);
  end loop;
end;
$$;;
