-- IVB Smart Attendance — Migration 21
-- Found by ivb_test_face_wiring().
--
-- THE PROBLEM: "the student's current consent" was resolved as
-- `order by recorded_at desc limit 1`. recorded_at is not unique — Postgres now() is the
-- TRANSACTION timestamp, so two consent rows written in one transaction share it exactly,
-- and even across transactions two writes in the same microsecond would tie. When they tie,
-- which row wins is whatever the planner felt like. For a column that decides whether a
-- biometric may be used, "whatever the planner felt like" is not good enough.
--
-- THE FIX: an identity column. Insertion order is then total and monotonic, so the latest
-- consent decision is unambiguous no matter how close together two writes land.

alter table public.face_consents
  add column if not exists seq bigint generated always as identity;

create index if not exists face_consents_latest_idx on public.face_consents (student_id, seq desc);

comment on column public.face_consents.seq is
  'Insertion order. THE tiebreaker for "which consent decision is current" — recorded_at
   alone is not unique and cannot answer that question deterministically.';

create or replace function public.ivb_face_consent_state(p_student_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  with latest as (
    select c.granted, c.policy_version, c.recorded_at
      from public.face_consents c
     where c.student_id = p_student_id
     order by c.seq desc
     limit 1
  )
  select jsonb_build_object(
    'granted',        coalesce((select granted from latest), false),
    'policy_version', (select policy_version from latest),
    'recorded_at',    (select recorded_at from latest),
    'has_template',   exists (select 1 from public.face_templates t
                               where t.student_id = p_student_id and t.is_active)
  );
$$;

comment on function public.ivb_face_consent_state(uuid) is
  'The student''s CURRENT consent, resolved by insertion order rather than by timestamp so
   that two decisions recorded in the same instant still order deterministically.';;
