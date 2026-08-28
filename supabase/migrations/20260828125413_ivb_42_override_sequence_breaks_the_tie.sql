-- IVB Smart Attendance — Migration 42
-- "Latest wins" needs something that cannot tie.
--
-- decided_at defaults to now(), and now() is the TRANSACTION timestamp. Two marks recorded
-- in one transaction get an identical decided_at, and `decided_at = max(decided_at)` then
-- matches both — so which one "stands" was whatever the aggregate happened to emit first.
-- The test caught it returning the SUPERSEDED mark.
--
-- In production two marks are two requests and two transactions, so this would have been
-- rare rather than impossible: a faculty member correcting themselves twice inside the same
-- second, or any future code that records two in one transaction. Rare and silent is worse
-- than common and loud — the register would simply have shown the wrong mark.
--
-- device_rebind_requests already solved this with a bigserial. Same answer here: seq is
-- insertion order, strictly increasing, and cannot tie. decided_at stays as the human-facing
-- timestamp, which is what it was always for.

alter table public.attendance_overrides add column seq bigserial not null;

comment on column public.attendance_overrides.seq is
  'Insertion order, and the tiebreaker for "which mark stands". decided_at cannot do that
   job: it defaults to now(), which is constant across a transaction.';

create index attendance_overrides_latest_idx
  on public.attendance_overrides (guest_lecture_id, student_id, seq desc);

create or replace function public.ivb_lecture_overrides(p_actor_id uuid, p_lecture_id uuid)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
begin
  if not public.ivb_may_manage_lecture(p_actor_id, p_lecture_id) then
    return jsonb_build_object('ok', false, 'error', 'FORBIDDEN');
  end if;

  return jsonb_build_object('ok', true, 'overrides', coalesce((
    select jsonb_agg(jsonb_build_object(
             'student_id',  o.student_id,
             'result',      o.result,
             'reason',      o.reason,
             'decided_at',  o.decided_at,
             'decided_by',  f.full_name,
             -- How many times this student has been marked by hand for this lecture. One is
             -- ordinary; a run of them is worth a question.
             'revisions',   (select count(*) from public.attendance_overrides e
                              where e.guest_lecture_id = o.guest_lecture_id
                                and e.student_id = o.student_id)
           ) order by o.seq desc)
      from public.attendance_overrides o
      join public.faculty f on f.id = o.decided_by
     where o.guest_lecture_id = p_lecture_id
       -- By seq, not by decided_at. See the column comment.
       and o.seq = (select max(e.seq) from public.attendance_overrides e
                     where e.guest_lecture_id = o.guest_lecture_id
                       and e.student_id = o.student_id)
  ), '[]'::jsonb));
end;
$$;

revoke execute on function public.ivb_lecture_overrides(uuid, uuid) from public, anon, authenticated;
grant execute on function public.ivb_lecture_overrides(uuid, uuid) to service_role;;
