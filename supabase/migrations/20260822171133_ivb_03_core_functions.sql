-- IVB Smart Attendance — Migration 03
-- The attendance math and the authorization resolver. Both live HERE and nowhere else.

-- ---------------------------------------------------------------------------
-- countable_seconds — THE single definition of countable time in the system.
-- ---------------------------------------------------------------------------
create or replace function public.countable_seconds(
  p_start       timestamptz,
  p_end         timestamptz,
  p_lunch_start timestamptz,
  p_lunch_end   timestamptz
) returns integer
language sql
immutable
parallel safe
set search_path = ''
as $$
  select case
    when p_start is null or p_end is null then 0
    else
      -- elapsed, floored at zero
      greatest(0, trunc(extract(epoch from (p_end - p_start))))::int
      -- minus the overlap of [start,end] with [lunch_start,lunch_end]
      - case
          when p_lunch_start is null or p_lunch_end is null then 0
          else greatest(0, trunc(extract(epoch from (
                 least(p_end, p_lunch_end) - greatest(p_start, p_lunch_start)
               ))))::int
        end
  end;
$$;

comment on function public.countable_seconds(timestamptz, timestamptz, timestamptz, timestamptz) is
  'countable_seconds(a,b,lunch_start,lunch_end) = max(0, b-a) - overlap([a,b],[lunch_start,lunch_end]).
   THE one and only definition of countable time. Every read path, the live view, the final
   calculation and the tests all call THIS. Never reimplement it in TypeScript.
   Null lunch bounds mean no exclusion. Reference lecture 10:00-17:00 with 13:00-14:00 lunch = 21600s.';

-- ---------------------------------------------------------------------------
-- recompute_attendance_session — rebuilds the cached totals FROM THE INTERVALS ALONE.
-- Idempotent, safe to run at any time.
-- ---------------------------------------------------------------------------
create or replace function public.recompute_attendance_session(p_session_id uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  s               record;
  l               record;
  v_effective_end timestamptz;
  v_total         int;
  v_verified      int;
  v_required      int;
  v_pct           numeric(5,2);
  v_result        text;
  v_status        text;
begin
  select * into s from public.attendance_sessions where id = p_session_id for update;
  if not found then
    return;
  end if;

  select * into l from public.guest_lectures where id = s.guest_lecture_id;

  -- If faculty stopped early, effective_end moves and the denominator shrinks with it,
  -- so nobody is punished for a lecture that was cut short.
  v_effective_end := coalesce(l.stopped_at, l.end_at);

  -- The denominator is ALWAYS the lecture's full countable total — never the time since
  -- the student punched in. A late joiner has already lost that time, by design.
  v_total := public.countable_seconds(l.start_at, v_effective_end, l.lunch_start_at, l.lunch_end_at);

  -- The numerator. Each interval is clamped to the lecture window, and an OPEN interval is
  -- credited only up to its last confirmed heartbeat.
  select coalesce(sum(
           public.countable_seconds(
             greatest(i.start_time, l.start_at),
             least(coalesce(i.end_time, i.last_heartbeat_at), v_effective_end),
             l.lunch_start_at,
             l.lunch_end_at
           )
         ), 0)::int
    into v_verified
    from public.attendance_intervals i
   where i.attendance_session_id = p_session_id;

  if v_total <= 0 then
    -- Degenerate lecture (lunch consumes the whole window). Nobody can earn time in it,
    -- so nobody passes it. Fail closed rather than marking the whole hall present.
    v_required := 0;
    v_pct      := 0;
    v_result   := 'ABSENT';
  else
    v_required := ceil(v_total * l.attendance_threshold / 100.0)::int;
    v_pct      := round(v_verified::numeric / v_total * 100, 2);
    -- The comparison is >=, not >. Exactly at threshold is PRESENT.
    v_result   := case when v_verified >= v_required then 'PRESENT' else 'ABSENT' end;
  end if;

  -- Status. Terminal states are set only on finalisation. THRESHOLD_REACHED is a live display
  -- state: time keeps accruing after it. PAUSED and LUNCH_BREAK are owned by the heartbeat and
  -- are never overwritten here — the payload carries threshold_reached separately.
  if s.is_final then
    v_status := case when v_result = 'PRESENT' then 'COMPLETED_PRESENT' else 'COMPLETED_ABSENT' end;
  elsif s.status = 'COUNTING' and v_result = 'PRESENT' then
    v_status := 'THRESHOLD_REACHED';
  elsif s.status = 'THRESHOLD_REACHED' and v_result = 'ABSENT' then
    v_status := 'COUNTING';
  else
    v_status := s.status;
  end if;

  update public.attendance_sessions
     set verified_seconds      = v_verified,
         attendance_percentage = v_pct,
         result                = v_result,
         status                = v_status,
         last_computed_at      = now(),
         completed_at          = case when s.is_final then coalesce(s.completed_at, now()) else s.completed_at end
   where id = p_session_id;
end;
$$;

comment on function public.recompute_attendance_session(uuid) is
  'Rebuilds verified_seconds and attendance_percentage from the intervals alone. The cached
   columns are only ever a cache; this function is what makes them true. Idempotent.';

-- ---------------------------------------------------------------------------
-- resolve_capabilities — THE single definition of "what is this person allowed to do".
-- ---------------------------------------------------------------------------
create or replace function public.resolve_capabilities(p_faculty_id uuid)
returns text[]
language sql
stable
set search_path = ''
as $$
  select case
    -- A base-role admin holds every capability implicitly. No grant rows are ever seeded for
    -- an admin — that is how you end up locking out your last administrator.
    when (select f.base_role from public.faculty f
           where f.id = p_faculty_id and f.status = 'active') = 'admin'
      then (select coalesce(array_agg(c.code order by c.sort_order, c.code), '{}'::text[])
              from public.capabilities c)
    when exists (select 1 from public.faculty f
                  where f.id = p_faculty_id and f.status = 'active')
      then (select coalesce(array_agg(g.capability_code order by g.capability_code), '{}'::text[])
              from public.capability_grants g
             where g.faculty_id = p_faculty_id
               and g.revoked_at is null)
    else '{}'::text[]
  end;
$$;

comment on function public.resolve_capabilities(uuid) is
  'Called on EVERY authenticated staff request. Never cache its result anywhere that outlives
   one request, and never bake it into a cookie or token — an admin flipping a switch off must
   take effect on that teacher''s very next request, with no re-login. An inactive staff member
   resolves to no capabilities at all.';;
