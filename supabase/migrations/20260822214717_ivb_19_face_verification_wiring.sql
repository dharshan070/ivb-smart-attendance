-- IVB Smart Attendance — Migration 19
-- Phase 7 WIRING. No provider, no model, no synthetic pass.
--
-- Everything a face check needs in order to be trustworthy exists here — consent with a
-- history, an append-only ledger of checks, a validity window, and the rule that a lecture
-- requiring face verification FAILS CLOSED while no provider is connected. What is missing
-- is exactly one thing: the vendor. Connecting it should touch the provider module and
-- nothing else.
--
-- BIOMETRIC DATA IS DIFFERENT. It cannot be reissued like a PIN. So:
--   * consent is explicit, versioned, and revocable, and withdrawing it deactivates the
--     stored template in the same transaction;
--   * only embeddings are ever stored, never images;
--   * these tables are service-role only, like everything else.

-- ---------------------------------------------------------------------------
-- face_consents — append-only. The current state is the most recent row.
-- ---------------------------------------------------------------------------
create table public.face_consents (
  id                          uuid primary key default gen_random_uuid(),
  student_id                  uuid not null references public.students(id) on delete cascade,
  granted                     boolean not null,
  policy_version              text not null,
  recorded_at                 timestamptz not null default now(),
  recorded_by_principal_type  text check (recorded_by_principal_type in ('student','faculty')),
  recorded_by_principal_id    uuid
);

create index face_consents_student_idx on public.face_consents (student_id, recorded_at desc);

comment on table public.face_consents is
  'Append-only consent history. A withdrawal is a new row, never an edit, so "did this
   student consent on the day their attendance was taken?" stays answerable forever.';

-- ---------------------------------------------------------------------------
-- face_verification_checks — the ledger of every attempt, pass or fail.
-- ---------------------------------------------------------------------------
create table public.face_verification_checks (
  id                uuid primary key default gen_random_uuid(),
  student_id        uuid not null references public.students(id) on delete cascade,
  guest_lecture_id  uuid references public.guest_lectures(id) on delete cascade,
  occasion          text not null check (occasion in ('REGISTRATION','PUNCH_IN','RESUME','PUNCH_OUT')),
  status            text not null check (status in ('PASS','FAIL','ERROR','NOT_ENABLED')),
  provider          text not null,
  model_version     text not null,
  match_score       numeric,
  liveness_score    numeric,
  reason            text,
  expires_at        timestamptz,
  created_at        timestamptz not null default now()
);

create index face_checks_lookup_idx
  on public.face_verification_checks (student_id, guest_lecture_id, status, expires_at desc);

comment on table public.face_verification_checks is
  'Every face check, including the failures. Scores are kept for audit and for tuning a
   threshold later; no image is ever stored, here or anywhere.';

-- Provider provenance on the template, so switching vendors is a migration rather than an
-- archaeology exercise.
alter table public.face_templates add column if not exists provider text;

alter table public.face_consents enable row level security;
alter table public.face_consents force row level security;
revoke all on public.face_consents from anon, authenticated;
grant all on public.face_consents to service_role;

alter table public.face_verification_checks enable row level security;
alter table public.face_verification_checks force row level security;
revoke all on public.face_verification_checks from anon, authenticated;
grant all on public.face_verification_checks to service_role;

-- ---------------------------------------------------------------------------
-- How long a successful check stays good for.
--
-- Long enough to cover capture -> punch-in without asking twice; short enough that it
-- cannot be reused later in the day. Lives here, like the grace window, so no caller can
-- widen it.
-- ---------------------------------------------------------------------------
create or replace function public.ivb_face_check_ttl_seconds()
returns int language sql immutable parallel safe set search_path = ''
as $$ select 300 $$;

-- ---------------------------------------------------------------------------
-- Consent
-- ---------------------------------------------------------------------------
create or replace function public.ivb_face_consent_state(p_student_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'granted',        coalesce((select c.granted from public.face_consents c
                                where c.student_id = p_student_id
                                order by c.recorded_at desc limit 1), false),
    'policy_version', (select c.policy_version from public.face_consents c
                        where c.student_id = p_student_id
                        order by c.recorded_at desc limit 1),
    'recorded_at',    (select c.recorded_at from public.face_consents c
                        where c.student_id = p_student_id
                        order by c.recorded_at desc limit 1),
    'has_template',   exists (select 1 from public.face_templates t
                               where t.student_id = p_student_id and t.is_active)
  );
$$;

create or replace function public.ivb_record_face_consent(
  p_student_id     uuid,
  p_granted        boolean,
  p_policy_version text
) returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_deactivated int := 0;
begin
  if not exists (select 1 from public.students where id = p_student_id and status = 'active') then
    return jsonb_build_object('ok', false, 'error', 'NO_SUCH_STUDENT');
  end if;

  insert into public.face_consents (student_id, granted, policy_version,
                                    recorded_by_principal_type, recorded_by_principal_id)
  values (p_student_id, p_granted, p_policy_version, 'student', p_student_id);

  -- Withdrawing consent must actually take the template out of use, in the same
  -- transaction. A consent flag that leaves a usable biometric behind is a consent flag
  -- that means nothing.
  if not p_granted then
    update public.face_templates set is_active = false
     where student_id = p_student_id and is_active;
    get diagnostics v_deactivated = row_count;
  end if;

  insert into public.audit_logs (actor_type, actor_id, action, entity_type, entity_id, after)
  values ('student', p_student_id,
          case when p_granted then 'FACE_CONSENT_GRANTED' else 'FACE_CONSENT_WITHDRAWN' end,
          'student', p_student_id,
          jsonb_build_object('policy_version', p_policy_version,
                             'templates_deactivated', v_deactivated));

  return jsonb_build_object('ok', true, 'granted', p_granted, 'templates_deactivated', v_deactivated);
end;
$$;

comment on function public.ivb_record_face_consent(uuid, boolean, text) is
  'Records consent or withdrawal. Withdrawal deactivates the stored template in the SAME
   transaction — consent that leaves a usable biometric behind is not consent.';

-- ---------------------------------------------------------------------------
-- Is there a live, unexpired PASS for this student and lecture?
--
-- This is what the verification chain consults. Note what it is NOT: a boolean the client
-- sent. It is a server-side fact about a row this server wrote.
-- ---------------------------------------------------------------------------
create or replace function public.ivb_face_check_valid(p_student_id uuid, p_lecture_id uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select 1
      from public.face_verification_checks c
     where c.student_id = p_student_id
       and c.guest_lecture_id = p_lecture_id
       and c.status = 'PASS'
       and c.expires_at is not null
       and c.expires_at > now()
  );
$$;

-- ---------------------------------------------------------------------------
-- Record a check. Only ever called by the server, after a provider actually ran.
-- ---------------------------------------------------------------------------
create or replace function public.ivb_record_face_check(
  p_student_id     uuid,
  p_lecture_id     uuid,
  p_occasion       text,
  p_status         text,
  p_provider       text,
  p_model_version  text,
  p_match_score    numeric,
  p_liveness_score numeric,
  p_reason         text
) returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_id      uuid;
  v_expires timestamptz;
begin
  -- Only a PASS gets a validity window. A FAIL is recorded so the ledger is complete, but
  -- it can never satisfy ivb_face_check_valid().
  if p_status = 'PASS' then
    v_expires := now() + make_interval(secs => public.ivb_face_check_ttl_seconds());
  end if;

  insert into public.face_verification_checks (
    student_id, guest_lecture_id, occasion, status, provider, model_version,
    match_score, liveness_score, reason, expires_at
  ) values (
    p_student_id, p_lecture_id, p_occasion, p_status, p_provider, p_model_version,
    p_match_score, p_liveness_score, p_reason, v_expires
  )
  returning id into v_id;

  return jsonb_build_object('ok', true, 'id', v_id, 'expires_at', v_expires);
end;
$$;

-- ---------------------------------------------------------------------------
-- Everything a route needs to decide what to show a student about face verification.
-- ---------------------------------------------------------------------------
create or replace function public.ivb_face_readiness(p_student_id uuid, p_lecture_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select public.ivb_face_consent_state(p_student_id)
      || jsonb_build_object(
           'check_valid', case when p_lecture_id is null then false
                               else public.ivb_face_check_valid(p_student_id, p_lecture_id) end,
           'ttl_seconds', public.ivb_face_check_ttl_seconds()
         );
$$;

-- ---------------------------------------------------------------------------
revoke execute on function public.ivb_face_check_ttl_seconds() from public, anon, authenticated;
revoke execute on function public.ivb_face_consent_state(uuid) from public, anon, authenticated;
revoke execute on function public.ivb_record_face_consent(uuid, boolean, text) from public, anon, authenticated;
revoke execute on function public.ivb_face_check_valid(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.ivb_record_face_check(uuid, uuid, text, text, text, text, numeric, numeric, text) from public, anon, authenticated;
revoke execute on function public.ivb_face_readiness(uuid, uuid) from public, anon, authenticated;

grant execute on function public.ivb_face_check_ttl_seconds() to service_role;
grant execute on function public.ivb_face_consent_state(uuid) to service_role;
grant execute on function public.ivb_record_face_consent(uuid, boolean, text) to service_role;
grant execute on function public.ivb_face_check_valid(uuid, uuid) to service_role;
grant execute on function public.ivb_record_face_check(uuid, uuid, text, text, text, text, numeric, numeric, text) to service_role;
grant execute on function public.ivb_face_readiness(uuid, uuid) to service_role;;
