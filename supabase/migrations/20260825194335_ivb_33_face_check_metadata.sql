-- IVB Smart Attendance — Migration 33
-- Somewhere to keep what the provider actually said.
--
-- Face++ returns its own recommended thresholds alongside every comparison — the confidence
-- that corresponds to a 1-in-1,000, 1-in-10,000 and 1-in-100,000 false-accept rate. Those
-- numbers are how you eventually calibrate a real threshold instead of keeping the 80 we
-- started with as a guess. Squeezing them into `reason` as free text would make them
-- unqueryable the moment anyone wanted to average them.

alter table public.face_verification_checks
  add column if not exists metadata jsonb;

comment on column public.face_verification_checks.metadata is
  'Provider detail kept for calibration and audit: the vendor''s own recommended thresholds,
   the challenge used for liveness, retry counts. NEVER an image, and never anything that
   could reconstruct one.';

-- Rebuilt to accept it. Same signature otherwise, so existing callers keep working.
create or replace function public.ivb_record_face_check(
  p_student_id     uuid,
  p_lecture_id     uuid,
  p_occasion       text,
  p_status         text,
  p_provider       text,
  p_model_version  text,
  p_match_score    numeric,
  p_liveness_score numeric,
  p_reason         text,
  p_metadata       jsonb default null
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
    match_score, liveness_score, reason, expires_at, metadata
  ) values (
    p_student_id, p_lecture_id, p_occasion, p_status, p_provider, p_model_version,
    p_match_score, p_liveness_score, p_reason, v_expires, p_metadata
  )
  returning id into v_id;

  return jsonb_build_object('ok', true, 'id', v_id, 'expires_at', v_expires);
end;
$$;

revoke execute on function public.ivb_record_face_check(uuid, uuid, text, text, text, text, numeric, numeric, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.ivb_record_face_check(uuid, uuid, text, text, text, text, numeric, numeric, text, jsonb)
  to service_role;

-- ---------------------------------------------------------------------------
-- A view for the calibration question this data exists to answer.
-- ---------------------------------------------------------------------------
create or replace view public.ivb_face_calibration as
  select provider,
         model_version,
         count(*)                                                as checks,
         count(*) filter (where status = 'PASS')                 as passed,
         round(avg(match_score) filter (where status = 'PASS'), 2)  as avg_pass_score,
         round(min(match_score) filter (where status = 'PASS'), 2)  as lowest_pass_score,
         round(max(match_score) filter (where status = 'FAIL'
                                          and reason = 'NO_MATCH'), 2) as highest_fail_score,
         -- The vendor's own 1-in-100,000 recommendation, averaged over real captures.
         round(avg((metadata->'thresholds'->>'1e-5')::numeric), 2) as avg_vendor_1e5
    from public.face_verification_checks
   where match_score is not null
   group by provider, model_version;

comment on view public.ivb_face_calibration is
  'The question this answers: is our threshold in the right place? Compare lowest_pass_score
   against highest_fail_score — if they overlap, the threshold is doing nothing useful. And
   compare both against avg_vendor_1e5, which is the vendor''s own view of a 1-in-100,000
   false-accept rate. Do not tune from fewer than a few hundred real checks.';

revoke all on public.ivb_face_calibration from anon, authenticated;
grant select on public.ivb_face_calibration to service_role;;
