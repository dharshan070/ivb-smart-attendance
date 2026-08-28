-- IVB Smart Attendance — Migration 40
-- A faculty member can mark a student by hand, ALONGSIDE what the server measured.
--
-- WHY THIS IS A SEPARATE TABLE AND NOT A COLUMN.
--
-- Rule 10: attendance data is append-oriented, and corrections are new rows plus an audit
-- entry, never a delete or a back-date. An `override_result` column on attendance_sessions
-- would be overwritten by the next correction and the first one would be gone. Here every
-- decision is a row, the latest is the effective one, and the sequence stays readable.
--
-- WHY IT IS KEYED ON (lecture, student) AND NOT ON attendance_session_id.
--
-- The main reason to mark somebody by hand is that there is nothing to correct: a flat
-- battery, a phone left at home, a student who was plainly in the room and has no session
-- at all. Hanging this off attendance_sessions would make it work for everybody EXCEPT the
-- people who need it.
--
-- WHAT IT DELIBERATELY DOES NOT DO.
--
-- It does not touch verified_seconds, percentage, or attendance_sessions.result. The
-- measured number stays exactly as measured and both are shown. "Attendance is earned time"
-- stays true, and a register can still show that a mark was given rather than earned —
-- which is the difference between a correction and a fiction.

create table public.attendance_overrides (
  id               uuid primary key default gen_random_uuid(),
  guest_lecture_id uuid not null references public.guest_lectures(id) on delete cascade,
  student_id       uuid not null references public.students(id) on delete cascade,
  result           text not null check (result in ('PRESENT', 'HALF_DAY', 'ABSENT')),
  -- Required, and not nullable. An override with no reason is not a record of anything, and
  -- it is the first thing anyone asks about months later.
  reason           text not null check (btrim(reason) <> ''),
  decided_by       uuid not null references public.faculty(id),
  decided_at       timestamptz not null default now()
);

comment on table public.attendance_overrides is
  'Faculty marks recorded ALONGSIDE the measured attendance, never instead of it. Append
   only: a change of mind is a new row and the latest decided_at wins. The measured
   verified_seconds and result are never modified by anything in here.';

create index attendance_overrides_lookup_idx
  on public.attendance_overrides (guest_lecture_id, student_id, decided_at desc);

alter table public.attendance_overrides enable row level security;
alter table public.attendance_overrides force row level security;

-- ---------------------------------------------------------------------------
-- Record one
-- ---------------------------------------------------------------------------
create or replace function public.ivb_override_attendance(
  p_actor_id   uuid,
  p_lecture_id uuid,
  p_student_id uuid,
  p_result     text,
  p_reason     text
) returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_reason text := btrim(coalesce(p_reason, ''));
  v_id     uuid;
begin
  if not public.ivb_may_manage_lecture(p_actor_id, p_lecture_id) then
    return jsonb_build_object('ok', false, 'error', 'FORBIDDEN',
      'message', 'That is not your lecture.');
  end if;

  if p_result not in ('PRESENT', 'HALF_DAY', 'ABSENT') then
    return jsonb_build_object('ok', false, 'error', 'BAD_RESULT',
      'message', 'A mark is present, half day, or absent.');
  end if;

  if v_reason = '' then
    return jsonb_build_object('ok', false, 'error', 'REASON_REQUIRED',
      'message', 'Say why. A mark with no reason cannot be explained later.');
  end if;

  if not exists (select 1 from public.students
                  where id = p_student_id and status = 'active') then
    return jsonb_build_object('ok', false, 'error', 'NO_SUCH_STUDENT');
  end if;

  insert into public.attendance_overrides
    (guest_lecture_id, student_id, result, reason, decided_by)
  values (p_lecture_id, p_student_id, p_result, left(v_reason, 400), p_actor_id)
  returning id into v_id;

  insert into public.audit_logs (actor_type, actor_id, action, entity_type, entity_id, after)
  values ('faculty', p_actor_id, 'ATTENDANCE_OVERRIDDEN', 'student', p_student_id,
          jsonb_build_object('lecture_id', p_lecture_id, 'result', p_result,
                             'reason', left(v_reason, 400)));

  return jsonb_build_object('ok', true, 'id', v_id, 'result', p_result);
end;
$$;

-- ---------------------------------------------------------------------------
-- Read the effective ones for a lecture
--
-- Latest per student. Earlier rows stay in the table and stay auditable; this returns what
-- currently stands.
-- ---------------------------------------------------------------------------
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
           ) order by o.decided_at desc)
      from public.attendance_overrides o
      join public.faculty f on f.id = o.decided_by
     where o.guest_lecture_id = p_lecture_id
       and o.decided_at = (select max(e.decided_at) from public.attendance_overrides e
                            where e.guest_lecture_id = o.guest_lecture_id
                              and e.student_id = o.student_id)
  ), '[]'::jsonb));
end;
$$;

do $$
declare fn text;
begin
  foreach fn in array array[
    'public.ivb_override_attendance(uuid, uuid, uuid, text, text)',
    'public.ivb_lecture_overrides(uuid, uuid)'
  ] loop
    execute format('revoke execute on function %s from public, anon, authenticated', fn);
    execute format('grant execute on function %s to service_role', fn);
  end loop;
end $$;;
