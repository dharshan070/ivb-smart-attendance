-- IVB Smart Attendance — Migration 13
-- The student's own headline figures.
--
-- Aggregated in SQL like everything else. "Overall attendance" is the ratio of ALL verified
-- seconds to ALL countable seconds across finalised lectures — not the mean of the
-- per-lecture percentages, which would let a 20-minute seminar outweigh a seven-hour day.
--
-- Only FINALISED sessions count towards it. Including a lecture that is still running would
-- drag a student's headline number down at 10:05 and creep it back up all day, which is
-- accurate about nothing and alarming to read.

create or replace function public.ivb_student_summary(p_student_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  with finalised as (
    select
      s.result,
      s.verified_seconds,
      public.countable_seconds(
        l.start_at, coalesce(l.stopped_at, l.end_at), l.lunch_start_at, l.lunch_end_at
      ) as countable_total
    from public.attendance_sessions s
    join public.guest_lectures l on l.id = s.guest_lecture_id
   where s.student_id = p_student_id
     and s.is_final
     and l.status <> 'CANCELLED'
  )
  select jsonb_build_object(
    'lectures_completed', (select count(*) from finalised),
    'present',            (select count(*) from finalised where result = 'PRESENT'),
    'absent',             (select count(*) from finalised where result = 'ABSENT'),
    'verified_seconds',   (select coalesce(sum(verified_seconds), 0) from finalised),
    'countable_seconds',  (select coalesce(sum(countable_total), 0) from finalised),
    'overall_percentage',
      coalesce(
        (select round(sum(verified_seconds)::numeric / nullif(sum(countable_total), 0) * 100, 2)
           from finalised),
        0
      ),
    -- Anything still running, so the home screen can offer a way back into it.
    'in_progress', (
      select count(*)
        from public.attendance_sessions s2
        join public.guest_lectures l2 on l2.id = s2.guest_lecture_id
       where s2.student_id = p_student_id
         and not s2.is_final
         and l2.status in ('ACTIVE', 'LUNCH_BREAK')
    )
  );
$$;

comment on function public.ivb_student_summary(uuid) is
  'Headline attendance figures for one student, aggregated over FINALISED lectures only.
   Weighted by seconds, not by lecture count, so a long day counts for what it is worth.';

revoke execute on function public.ivb_student_summary(uuid) from public, anon, authenticated;
grant execute on function public.ivb_student_summary(uuid) to service_role;;
