-- IVB Smart Attendance — Migration 36
-- A mobile-only refusal, like a device refusal, is not a credential failure.
--
-- Same reasoning as migration 34. The mobile-only check runs AFTER the PIN has been
-- verified, so a student turned away for sitting at a lab desktop got their PIN right.
-- Counting it towards the five-in-fifteen-minutes lockout would mean they move to their
-- phone, find themselves locked out anyway, and be told "Invalid credentials" — which sends
-- them to the office to have a PIN reset that was never the problem.
--
-- Recorded, so the ledger can answer "why could nobody sign in on Tuesday". Never counted.

alter table public.login_attempts drop constraint login_attempts_outcome_check;

alter table public.login_attempts add constraint login_attempts_outcome_check
  check (outcome in (
    'SUCCESS','INVALID','LOCKED','RATE_LIMITED',
    'SET_SECRET_REQUIRED','ENROL_2FA_REQUIRED',
    'TWO_FACTOR_REQUIRED','TWO_FACTOR_FAILED',
    'DEVICE_NOT_BOUND','MOBILE_ONLY_REFUSED'));

create or replace function public.ivb_login_rate_limited(
  p_identifier_hash text,
  p_ip_hash         text
) returns boolean
language sql
stable
set search_path = ''
as $$
  select
    (select count(*) from public.login_attempts
      where identifier_hash = p_identifier_hash
        and outcome not in ('SUCCESS', 'DEVICE_NOT_BOUND', 'MOBILE_ONLY_REFUSED')
        and occurred_at > now() - interval '15 minutes') >= 5
    or
    (p_ip_hash is not null and
     (select count(*) from public.login_attempts
       where ip_hash = p_ip_hash
         and outcome not in ('SUCCESS', 'DEVICE_NOT_BOUND', 'MOBILE_ONLY_REFUSED')
         and occurred_at > now() - interval '15 minutes') >= 20);
$$;

comment on function public.ivb_login_rate_limited(text, text) is
  'The account lockout. SUCCESS does not count, and neither do DEVICE_NOT_BOUND or
   MOBILE_ONLY_REFUSED — both are decisions taken after the PIN already checked out, not
   failed credentials, and counting them would lock a student out for owning a new phone or
   for sitting at the wrong machine.';

revoke execute on function public.ivb_login_rate_limited(text, text) from public, anon, authenticated;
grant execute on function public.ivb_login_rate_limited(text, text) to service_role;

-- ---------------------------------------------------------------------------
-- Extend the existing proof rather than starting a second suite.
-- ---------------------------------------------------------------------------
create or replace function public.ivb_test_device_login_gate()
returns table (name text, expected text, actual text, verdict text)
language plpgsql
set search_path = ''
as $$
declare
  v_id    text := 'zz-device-gate-identifier';
  v_other text := 'zz-device-gate-untouched';
  v_ip    text := 'zz-device-gate-ip';
begin
  delete from public.login_attempts where identifier_hash in (v_id, v_other) or ip_hash = v_ip;

  insert into public.login_attempts (identifier_hash, ip_hash, outcome)
  select v_id, v_ip, 'DEVICE_NOT_BOUND' from generate_series(1, 25);

  name := 'a device refusal is recordable — the ledger is not silent about it';
  expected := '25 rows';
  actual := (select count(*)::text from public.login_attempts
              where identifier_hash = v_id) || ' rows';
  verdict := case when (select count(*) from public.login_attempts
                         where identifier_hash = v_id) = 25
             then 'PASS' else 'FAIL' end;
  return next;

  name := 'twenty-five device refusals never lock the identifier out';
  expected := 'false';
  actual := public.ivb_login_rate_limited(v_id, null)::text;
  verdict := case when not public.ivb_login_rate_limited(v_id, null) then 'PASS' else 'FAIL' end;
  return next;

  name := '  ...nor the address they came from';
  expected := 'false';
  actual := public.ivb_login_rate_limited(v_other, v_ip)::text;
  verdict := case when not public.ivb_login_rate_limited(v_other, v_ip) then 'PASS' else 'FAIL' end;
  return next;

  -- ---- the same promise, for the mobile-only refusal --------------------
  delete from public.login_attempts where identifier_hash in (v_id, v_other) or ip_hash = v_ip;

  insert into public.login_attempts (identifier_hash, ip_hash, outcome)
  select v_id, v_ip, 'MOBILE_ONLY_REFUSED' from generate_series(1, 25);

  name := 'a mobile-only refusal is recordable too';
  expected := '25 rows';
  actual := (select count(*)::text from public.login_attempts
              where identifier_hash = v_id) || ' rows';
  verdict := case when (select count(*) from public.login_attempts
                         where identifier_hash = v_id) = 25
             then 'PASS' else 'FAIL' end;
  return next;

  name := 'a class refused for being on desktops never locks any of them out';
  expected := 'false';
  actual := public.ivb_login_rate_limited(v_id, null)::text;
  verdict := case when not public.ivb_login_rate_limited(v_id, null) then 'PASS' else 'FAIL' end;
  return next;

  name := '  ...nor the one address a whole lab shares';
  expected := 'false';
  actual := public.ivb_login_rate_limited(v_other, v_ip)::text;
  verdict := case when not public.ivb_login_rate_limited(v_other, v_ip) then 'PASS' else 'FAIL' end;
  return next;

  -- Excluding two outcomes must not quietly disarm the lockout for every other one.
  insert into public.login_attempts (identifier_hash, ip_hash, outcome)
  select v_id, v_ip, 'INVALID' from generate_series(1, 5);

  name := 'wrong PINs mixed in among them still lock the identifier out';
  expected := 'true';
  actual := public.ivb_login_rate_limited(v_id, null)::text;
  verdict := case when public.ivb_login_rate_limited(v_id, null) then 'PASS' else 'FAIL' end;
  return next;

  delete from public.login_attempts where identifier_hash in (v_id, v_other) or ip_hash = v_ip;
end;
$$;

comment on function public.ivb_test_device_login_gate() is
  'That a device refusal and a mobile-only refusal are both written down, and that writing
   them down costs the student nothing.';

revoke execute on function public.ivb_test_device_login_gate() from public, anon, authenticated;
grant execute on function public.ivb_test_device_login_gate() to service_role;;
