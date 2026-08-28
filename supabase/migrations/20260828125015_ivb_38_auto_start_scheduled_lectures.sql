-- IVB Smart Attendance — Migration 38
-- A scheduled lecture starts itself at start_at.
--
-- WHY THIS IS SAFE, AND WHY IT CHANGES NO ATTENDANCE MATH.
--
-- The engine already credits nothing before start_at and nothing after effective_end,
-- whatever the status column says. Status is what the SCREENS read: a lecture sitting at
-- SCHEDULED at 10:05 tells sixty students they cannot join something that has begun, and
-- makes a faculty member's first job of the morning pressing a button that the clock has
-- already made true.
--
-- So this moves the status, and only the status. It does not touch start_at, end_at,
-- stopped_at, any interval, or any total. If this job never ran, every number in the system
-- would still be identical — which is the property that makes it safe to automate.
--
-- It deliberately does NOT auto-stop. Stopping early moves effective_end and SHRINKS the
-- denominator, so it changes what students are measured against. That stays a decision a
-- person takes.

create or replace function public.ivb_start_due_lectures()
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_started integer := 0;
  v_lunched integer := 0;
  r record;
begin
  -- Same gates as ivb_start_lecture, minus the ownership check: nobody is acting, the
  -- clock is. A cancelled or already-stopped lecture is left exactly where it is.
  for r in
    select id, status, lunch_start_at, lunch_end_at, started_at
      from public.guest_lectures
     where status = 'SCHEDULED'
       and stopped_at is null
       and now() >= start_at
       and now() <  end_at
     order by start_at
     for update skip locked
  loop
    update public.guest_lectures
       set status     = case
                          when r.lunch_start_at is not null
                               and now() >= r.lunch_start_at and now() < r.lunch_end_at
                          then 'LUNCH_BREAK' else 'ACTIVE'
                        end,
           started_at = coalesce(r.started_at, now())
     where id = r.id;

    -- actor_type 'system' because no person did this. The audit log should never imply a
    -- faculty member pressed a button they did not press.
    insert into public.audit_logs (actor_type, actor_id, action, entity_type, entity_id, before, after)
    values ('system', null, 'LECTURE_AUTO_STARTED', 'guest_lecture', r.id,
            jsonb_build_object('status', r.status),
            jsonb_build_object('status', 'ACTIVE', 'started_at', now(), 'by', 'schedule'));

    v_started := v_started + 1;
  end loop;

  -- A lecture that was started before lunch and is now inside it should show LUNCH_BREAK,
  -- and come back out again afterwards. The engine already excludes lunch either way; this
  -- is so the screen agrees with the clock.
  update public.guest_lectures
     set status = 'LUNCH_BREAK'
   where status = 'ACTIVE'
     and stopped_at is null
     and lunch_start_at is not null
     and now() >= lunch_start_at
     and now() <  lunch_end_at;
  get diagnostics v_lunched = row_count;

  update public.guest_lectures
     set status = 'ACTIVE'
   where status = 'LUNCH_BREAK'
     and stopped_at is null
     and (lunch_end_at is null or now() >= lunch_end_at)
     and now() < end_at;

  return jsonb_build_object('started', v_started, 'moved_to_lunch', v_lunched);
end;
$$;

comment on function public.ivb_start_due_lectures() is
  'Moves SCHEDULED lectures to ACTIVE once their start_at has passed, and keeps the status
   in step with the lunch window. Status only — it changes no attendance number, which is
   what makes it safe to run unattended. Does NOT auto-stop: stopping shrinks the
   denominator and stays a human decision.';

revoke execute on function public.ivb_start_due_lectures() from public, anon, authenticated;
grant execute on function public.ivb_start_due_lectures() to service_role;

-- Every minute, like the sweeper. pg_cron's finest granularity, and close enough that a
-- student refreshing at 10:00 sees a lecture that has begun.
select cron.schedule(
  'ivb-start-due-lectures',
  '* * * * *',
  $job$select public.ivb_start_due_lectures()$job$
);;
