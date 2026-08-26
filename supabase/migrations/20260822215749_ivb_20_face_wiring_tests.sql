-- IVB Smart Attendance — Migration 20
-- The Phase 7 wiring, executable.
--
-- These prove the parts that exist WITHOUT a provider: consent and its consequences, the
-- validity window, and the rule that only a live PASS can ever satisfy a check. When a
-- vendor is connected, the adapter gets its own tests; none of these should need changing.

create or replace function public.ivb_test_face_wiring()
returns table (name text, expected text, actual text, verdict text)
language plpgsql
set search_path = ''
as $$
declare
  v_student uuid;
  v_faculty uuid;
  v_lecture uuid;
  v_state   jsonb;
  v_res     jsonb;
  v_count   int;
begin
  insert into public.faculty (full_name, email)
  values ('Face Harness', 'zz-face-harness@ivb.invalid') returning id into v_faculty;
  insert into public.students (roll_number, full_name)
  values ('ZZTEST-FACE1', 'Face Student') returning id into v_student;
  insert into public.guest_lectures (title, faculty_id, start_at, end_at, attendance_threshold,
                                     status, require_face_verification)
  values ('Face harness lecture', v_faculty, now() - interval '1 hour', now() + interval '3 hours',
          75, 'ACTIVE', true)
  returning id into v_lecture;

  -- ===== Consent defaults to NO ==========================================
  v_state := public.ivb_face_consent_state(v_student);
  name := 'a student has not consented until they say so';
  expected := 'granted=false, has_template=false';
  actual := 'granted=' || (v_state->>'granted') || ', has_template=' || (v_state->>'has_template');
  verdict := case when not (v_state->>'granted')::boolean
                   and not (v_state->>'has_template')::boolean then 'PASS' else 'FAIL' end;
  return next;

  -- ===== Granting consent ================================================
  v_res := public.ivb_record_face_consent(v_student, true, 'test-v1');
  v_state := public.ivb_face_consent_state(v_student);
  name := 'granting consent is recorded with the policy version they agreed to';
  expected := 'granted=true, policy_version=test-v1';
  actual := 'granted=' || (v_state->>'granted') || ', policy_version=' || coalesce(v_state->>'policy_version', 'none');
  verdict := case when (v_state->>'granted')::boolean
                   and v_state->>'policy_version' = 'test-v1' then 'PASS' else 'FAIL' end;
  return next;

  -- ===== A registered template ===========================================
  insert into public.face_templates (student_id, embedding, model_version, provider, is_active)
  values (v_student, '\x0102030405'::bytea, 'harness-v0', 'harness', true);

  v_state := public.ivb_face_consent_state(v_student);
  name := 'a registered template shows as registered';
  expected := 'has_template=true';
  actual := 'has_template=' || (v_state->>'has_template');
  verdict := case when (v_state->>'has_template')::boolean then 'PASS' else 'FAIL' end;
  return next;

  -- ===== The validity window =============================================
  name := 'with no check on file, nothing is valid';
  expected := 'false';
  actual := public.ivb_face_check_valid(v_student, v_lecture)::text;
  verdict := case when not public.ivb_face_check_valid(v_student, v_lecture) then 'PASS' else 'FAIL' end;
  return next;

  -- A FAILED check is recorded, but must never satisfy anything.
  perform public.ivb_record_face_check(v_student, v_lecture, 'PUNCH_IN', 'FAIL',
                                       'harness', 'harness-v0', 0.11, 0.90, 'NO_MATCH');
  name := 'a FAILED check is recorded but never satisfies the requirement';
  expected := 'false';
  actual := public.ivb_face_check_valid(v_student, v_lecture)::text;
  verdict := case when not public.ivb_face_check_valid(v_student, v_lecture) then 'PASS' else 'FAIL' end;
  return next;

  perform public.ivb_record_face_check(v_student, v_lecture, 'PUNCH_IN', 'PASS',
                                       'harness', 'harness-v0', 0.97, 0.95, null);
  name := 'a PASS satisfies it, for a bounded window';
  expected := 'true';
  actual := public.ivb_face_check_valid(v_student, v_lecture)::text;
  verdict := case when public.ivb_face_check_valid(v_student, v_lecture) then 'PASS' else 'FAIL' end;
  return next;

  -- Age the PASS past its expiry.
  update public.face_verification_checks
     set expires_at = now() - interval '1 second'
   where student_id = v_student and status = 'PASS';

  name := 'an expired PASS stops satisfying it — a check cannot be reused later in the day';
  expected := 'false';
  actual := public.ivb_face_check_valid(v_student, v_lecture)::text;
  verdict := case when not public.ivb_face_check_valid(v_student, v_lecture) then 'PASS' else 'FAIL' end;
  return next;

  -- A PASS for a DIFFERENT lecture must not carry over.
  perform public.ivb_record_face_check(v_student, null, 'REGISTRATION', 'PASS',
                                       'harness', 'harness-v0', 0.99, 0.99, null);
  name := 'a check for another lecture does not carry over to this one';
  expected := 'false';
  actual := public.ivb_face_check_valid(v_student, v_lecture)::text;
  verdict := case when not public.ivb_face_check_valid(v_student, v_lecture) then 'PASS' else 'FAIL' end;
  return next;

  -- ===== Withdrawal actually withdraws ===================================
  v_res := public.ivb_record_face_consent(v_student, false, 'test-v1');
  select count(*) into v_count
    from public.face_templates where student_id = v_student and is_active;

  name := 'withdrawing consent deactivates the stored template in the same transaction';
  expected := 'granted=false, 0 active templates, 1 deactivated';
  v_state := public.ivb_face_consent_state(v_student);
  actual := 'granted=' || (v_state->>'granted') || ', ' || v_count || ' active templates, '
            || (v_res->>'templates_deactivated') || ' deactivated';
  verdict := case when not (v_state->>'granted')::boolean
                   and v_count = 0
                   and (v_res->>'templates_deactivated')::int = 1 then 'PASS' else 'FAIL' end;
  return next;

  -- ===== The history survives ============================================
  select count(*) into v_count from public.face_consents where student_id = v_student;
  name := 'consent history is append-only — the grant and the withdrawal both survive';
  expected := '2 rows';
  actual := v_count || ' rows';
  verdict := case when v_count = 2 then 'PASS' else 'FAIL' end;
  return next;

  -- ===== The ledger keeps failures too ===================================
  select count(*) into v_count
    from public.face_verification_checks where student_id = v_student and status = 'FAIL';
  name := 'failed checks stay in the ledger, so a pattern of failures is visible';
  expected := '1 failure recorded';
  actual := v_count || ' failure(s) recorded';
  verdict := case when v_count = 1 then 'PASS' else 'FAIL' end;
  return next;

  -- ===== Clean up ========================================================
  delete from public.face_verification_checks where student_id = v_student;
  delete from public.face_consents where student_id = v_student;
  delete from public.face_templates where student_id = v_student;
  delete from public.audit_logs where actor_id = v_student or entity_id = v_student;
  delete from public.guest_lectures where id = v_lecture;
  delete from public.students where id = v_student;
  delete from public.faculty where id = v_faculty;
end;
$$;

comment on function public.ivb_test_face_wiring() is
  'Phase 7 wiring: consent and its consequences, the validity window, and the rule that only
   a live PASS satisfies a check. Provider-independent — connecting a vendor should not
   require changing any of these.';

revoke execute on function public.ivb_test_face_wiring() from public, anon, authenticated;
grant execute on function public.ivb_test_face_wiring() to service_role;;
