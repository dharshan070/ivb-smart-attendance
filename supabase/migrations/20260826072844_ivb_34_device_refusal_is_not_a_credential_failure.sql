-- IVB Smart Attendance — Migration 34
-- A device refusal is not a credential failure.
--
-- ivb_check_student_device runs AFTER the PIN has been verified, so a student turned away
-- for an unrecognised device got their PIN RIGHT. Recording that in the login ledger as
-- just another non-SUCCESS row would count it towards the five-failures-in-fifteen-minutes
-- lockout: a student with a new phone would be refused, try again four times, and then be
-- told "Invalid credentials" — a lockout they did not earn, hiding the real cause behind a
-- message that sends them to the wrong person for help.
--
-- So the outcome is recordable, and explicitly not countable. The ledger stays complete;
-- the lockout stays about credentials.

alter table public.login_attempts drop constraint login_attempts_outcome_check;

alter table public.login_attempts add constraint login_attempts_outcome_check
  check (outcome in (
    'SUCCESS','INVALID','LOCKED','RATE_LIMITED',
    'SET_SECRET_REQUIRED','ENROL_2FA_REQUIRED',
    'TWO_FACTOR_REQUIRED','TWO_FACTOR_FAILED',
    'DEVICE_NOT_BOUND'));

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
        and outcome not in ('SUCCESS', 'DEVICE_NOT_BOUND')
        and occurred_at > now() - interval '15 minutes') >= 5
    or
    (p_ip_hash is not null and
     (select count(*) from public.login_attempts
       where ip_hash = p_ip_hash
         and outcome not in ('SUCCESS', 'DEVICE_NOT_BOUND')
         and occurred_at > now() - interval '15 minutes') >= 20);
$$;

comment on function public.ivb_login_rate_limited(text, text) is
  'The account lockout. SUCCESS does not count, and neither does DEVICE_NOT_BOUND — that
   one is a device decision taken after the PIN already checked out, not a failed
   credential, and counting it would lock a student out for owning a new phone.';

revoke execute on function public.ivb_login_rate_limited(text, text) from public, anon, authenticated;
grant execute on function public.ivb_login_rate_limited(text, text) to service_role;

-- ---------------------------------------------------------------------------
-- Proof, not assertion.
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

  -- Excluding one outcome must not quietly disarm the lockout for every other one.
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
  'That a device refusal is written down, and that writing it down costs the student
   nothing.';

revoke execute on function public.ivb_test_device_login_gate() from public, anon, authenticated;
grant execute on function public.ivb_test_device_login_gate() to service_role;;
