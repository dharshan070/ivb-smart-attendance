-- IVB Smart Attendance — Migration 39
-- Weekly housekeeping, of the two tables that are genuinely disposable.
--
-- WHAT IS PRUNED, AND WHY ONLY THIS.
--
-- app_sessions   — a revoked or long-expired session is a dead cookie. Nothing reads it.
-- login_attempts — the lockout counts a FIFTEEN MINUTE window. A row from last Tuesday
--                  cannot affect any decision this system makes.
--
-- WHAT IS NOT PRUNED, AND WHY NOT.
--
-- audit_logs, attendance_sessions, attendance_intervals, verification_events,
-- face_verification_checks, guest_lectures — every one of these is EVIDENCE. When a student
-- says "the app says I was absent and I was there", the answer lives in those rows. Rule 10
-- makes attendance data append-oriented for that reason, and an audit log that is deleted
-- weekly cannot answer a question asked in week three.
--
-- The size argument does not survive contact with the numbers either: at the time this was
-- written the whole database was 1.3 MB, of which audit_logs was 240 kB, against a 500 MB
-- tier. Deleting the record to reclaim a quarter of a megabyte is a bad trade in any month.
--
-- Retention on face_verification_checks is a REAL and separate obligation — biometric data
-- should not be kept indefinitely — but that is a privacy decision with a defensible period
-- behind it, not server housekeeping, and it is still owed. Do not fold it in here.

create or replace function public.ivb_prune_operational_rows()
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_sessions integer := 0;
  v_attempts integer := 0;
begin
  -- Keep a week of dead sessions. Long enough that "was I signed in on Tuesday" is still
  -- answerable from app_sessions; short enough that the table does not grow forever.
  delete from public.app_sessions
   where (revoked_at is not null and revoked_at < now() - interval '7 days')
      or (expires_at < now() - interval '7 days');
  get diagnostics v_sessions = row_count;

  -- The lockout window is fifteen minutes. A day is already forty-eight times more history
  -- than any decision needs, and leaves enough to answer "why could nobody sign in at 09:50".
  delete from public.login_attempts
   where occurred_at < now() - interval '1 day';
  get diagnostics v_attempts = row_count;

  -- Recorded, because a job that quietly removes rows and leaves no trace is exactly the
  -- kind of thing that makes a later "where did that go?" unanswerable.
  insert into public.audit_logs (actor_type, actor_id, action, entity_type, entity_id, after)
  values ('system', null, 'OPERATIONAL_PRUNE', null, null,
          jsonb_build_object('app_sessions', v_sessions, 'login_attempts', v_attempts));

  return jsonb_build_object('app_sessions', v_sessions, 'login_attempts', v_attempts);
end;
$$;

comment on function public.ivb_prune_operational_rows() is
  'Weekly cleanup of dead sessions and stale login attempts — the only two IVB tables with
   no evidentiary value past their window. Deliberately does NOT touch audit_logs,
   attendance, verification events, face checks or lectures: those are what answer an
   attendance dispute.';

revoke execute on function public.ivb_prune_operational_rows() from public, anon, authenticated;
grant execute on function public.ivb_prune_operational_rows() to service_role;

-- Sunday 03:20 UTC — nobody is taking attendance, and it is off the top of the hour so it
-- does not pile onto every other cron in the world.
select cron.schedule(
  'ivb-weekly-operational-prune',
  '20 3 * * 0',
  $job$select public.ivb_prune_operational_rows()$job$
);;
