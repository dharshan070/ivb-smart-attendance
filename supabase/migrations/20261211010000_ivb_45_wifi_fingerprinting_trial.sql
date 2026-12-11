-- IVB Wi-Fi fingerprint trial. This schema is isolated from attendance tables and RPCs.
-- Do not apply to production until the trial migration is reviewed and scheduled.

create table if not exists public.wifi_trial_authorizations (
  student_id uuid primary key references public.students(id) on delete restrict,
  authorized_by uuid not null references public.faculty(id) on delete restrict,
  authorized_at timestamptz not null default now(),
  consented_at timestamptz,
  consent_version text,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  check ((consented_at is null) = (consent_version is null))
);

create table if not exists public.wifi_trial_sessions (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.students(id) on delete restrict,
  device_category text not null check (length(device_category) between 1 and 80),
  started_at timestamptz not null default now(),
  ended_at timestamptz,
  created_at timestamptz not null default now(),
  check (ended_at is null or ended_at >= started_at)
);
create unique index if not exists wifi_trial_one_open_session_per_student
  on public.wifi_trial_sessions(student_id) where ended_at is null;
create index if not exists wifi_trial_sessions_student_time
  on public.wifi_trial_sessions(student_id, started_at desc);

create table if not exists public.wifi_trial_samples (
  id uuid primary key default gen_random_uuid(),
  session_id uuid references public.wifi_trial_sessions(id) on delete restrict,
  tester_id uuid references public.students(id) on delete restrict,
  actual_location text not null check (actual_location in ('7TH_CLASSROOM','7TH_CORRIDOR','3RD_FLOOR','2ND_FLOOR','1ST_FLOOR','GROUND_FLOOR','PARKING','OTHER')),
  sample_source text not null check (sample_source in ('provided_baseline','android_scan','manual_entry')),
  baseline_key text unique,
  captured_at timestamptz,
  scan_freshness_ms integer check (scan_freshness_ms is null or scan_freshness_ms >= 0),
  connected_ssid text,
  connected_bssid text,
  wifi_connection_status text not null default 'unknown' check (wifi_connection_status in ('connected','disconnected','unknown')),
  device_category text,
  measurements jsonb not null check (jsonb_typeof(measurements) = 'array'),
  classification text not null check (classification in ('MATCH','MISMATCH','UNCERTAIN','REFERENCE')),
  similarity_score real check (similarity_score is null or (similarity_score >= 0 and similarity_score <= 1)),
  predicted_location text check (predicted_location is null or predicted_location in ('7TH_CLASSROOM','7TH_CORRIDOR','3RD_FLOOR','2ND_FLOOR','1ST_FLOOR','GROUND_FLOOR','PARKING','OTHER')),
  created_at timestamptz not null default now(),
  check ((sample_source = 'provided_baseline' and session_id is null and tester_id is null and baseline_key is not null and classification = 'REFERENCE')
      or (sample_source <> 'provided_baseline' and session_id is not null and tester_id is not null and baseline_key is null and classification <> 'REFERENCE'))
);
create index if not exists wifi_trial_samples_location_time on public.wifi_trial_samples(actual_location, created_at desc);
create index if not exists wifi_trial_samples_tester_time on public.wifi_trial_samples(tester_id, created_at desc);

-- Exact supplied classroom scans only. The missing AP01 5 GHz value in scan 2 remains absent.
insert into public.wifi_trial_samples
  (actual_location, sample_source, baseline_key, device_category, measurements, classification)
select '7TH_CLASSROOM', 'provided_baseline', 'ivb_7th_classroom_scan_1', 'provided reference · scan 1',
  jsonb_build_array(
    jsonb_build_object('ap_id','AP01','bssid','5C:83:6C:50:EA:A0','frequency_band','2.4GHz','signal_dbm',-60),
    jsonb_build_object('ap_id','AP01','bssid','5C:83:6C:90:EA:A0','frequency_band','5GHz','signal_dbm',-61),
    jsonb_build_object('ap_id','AP02','bssid','5C:83:6C:51:86:B0','frequency_band','2.4GHz','signal_dbm',-55),
    jsonb_build_object('ap_id','AP02','bssid','5C:83:6C:91:86:B0','frequency_band','5GHz','signal_dbm',-58),
    jsonb_build_object('ap_id','AP03','bssid','5C:83:6C:61:58:20','frequency_band','2.4GHz','signal_dbm',-66),
    jsonb_build_object('ap_id','AP03','bssid','5C:83:6C:A1:58:20','frequency_band','5GHz','signal_dbm',-72),
    jsonb_build_object('ap_id','AP04','bssid','5C:83:6C:54:7E:40','frequency_band','2.4GHz','signal_dbm',-40),
    jsonb_build_object('ap_id','AP04','bssid','5C:83:6C:94:7E:40','frequency_band','5GHz','signal_dbm',-46),
    jsonb_build_object('ap_id','AP05','bssid','5C:83:6C:54:A0:A0','frequency_band','2.4GHz','signal_dbm',-66),
    jsonb_build_object('ap_id','AP05','bssid','5C:83:6C:94:A0:A0','frequency_band','5GHz','signal_dbm',-63),
    jsonb_build_object('ap_id','AP06','bssid','5C:83:6C:54:DB:60','frequency_band','2.4GHz','signal_dbm',-73),
    jsonb_build_object('ap_id','AP06','bssid','5C:83:6C:94:DB:60','frequency_band','5GHz','signal_dbm',-76),
    jsonb_build_object('ap_id','AP07','bssid','5C:83:6C:55:09:90','frequency_band','2.4GHz','signal_dbm',-63),
    jsonb_build_object('ap_id','AP07','bssid','5C:83:6C:95:09:90','frequency_band','5GHz','signal_dbm',-70)
  ), 'REFERENCE'
where not exists (select 1 from public.wifi_trial_samples where baseline_key = 'ivb_7th_classroom_scan_1');

insert into public.wifi_trial_samples
  (actual_location, sample_source, baseline_key, device_category, measurements, classification)
select '7TH_CLASSROOM', 'provided_baseline', 'ivb_7th_classroom_scan_2', 'provided reference · scan 2',
  jsonb_build_array(
    jsonb_build_object('ap_id','AP01','bssid','5C:83:6C:50:EA:A0','frequency_band','2.4GHz','signal_dbm',-53),
    jsonb_build_object('ap_id','AP02','bssid','5C:83:6C:51:86:B0','frequency_band','2.4GHz','signal_dbm',-54),
    jsonb_build_object('ap_id','AP02','bssid','5C:83:6C:91:86:B0','frequency_band','5GHz','signal_dbm',-57),
    jsonb_build_object('ap_id','AP03','bssid','5C:83:6C:61:58:20','frequency_band','2.4GHz','signal_dbm',-59),
    jsonb_build_object('ap_id','AP03','bssid','5C:83:6C:A1:58:20','frequency_band','5GHz','signal_dbm',-71),
    jsonb_build_object('ap_id','AP04','bssid','5C:83:6C:54:7E:40','frequency_band','2.4GHz','signal_dbm',-35),
    jsonb_build_object('ap_id','AP04','bssid','5C:83:6C:94:7E:40','frequency_band','5GHz','signal_dbm',-39),
    jsonb_build_object('ap_id','AP05','bssid','5C:83:6C:54:A0:A0','frequency_band','2.4GHz','signal_dbm',-56),
    jsonb_build_object('ap_id','AP05','bssid','5C:83:6C:94:A0:A0','frequency_band','5GHz','signal_dbm',-67),
    jsonb_build_object('ap_id','AP06','bssid','5C:83:6C:54:DB:60','frequency_band','2.4GHz','signal_dbm',-69),
    jsonb_build_object('ap_id','AP06','bssid','5C:83:6C:94:DB:60','frequency_band','5GHz','signal_dbm',-76),
    jsonb_build_object('ap_id','AP07','bssid','5C:83:6C:55:09:90','frequency_band','2.4GHz','signal_dbm',-63),
    jsonb_build_object('ap_id','AP07','bssid','5C:83:6C:95:09:90','frequency_band','5GHz','signal_dbm',-62)
  ), 'REFERENCE'
where not exists (select 1 from public.wifi_trial_samples where baseline_key = 'ivb_7th_classroom_scan_2');

-- Enforce tester consent and session ownership at the database boundary as a second guard.
create or replace function public.ivb_wifi_trial_guard_session()
returns trigger
language plpgsql
set search_path = ''
as $$
declare v_authorized uuid;
begin
  select a.student_id into v_authorized
    from public.wifi_trial_authorizations a
   where a.student_id = new.student_id
     and a.revoked_at is null
     and a.consented_at is not null
     and a.consent_version = 'wifi-fingerprint-trial-v1'
   for update;
  if v_authorized is null then
    raise exception 'Wi-Fi trial tester authorization and consent are required' using errcode = '42501';
  end if;
  return new;
end;
$$;

create or replace function public.ivb_wifi_trial_guard_sample()
returns trigger
language plpgsql
set search_path = ''
as $$
declare v_authorized uuid; v_session uuid;
begin
  if new.sample_source = 'provided_baseline' then return new; end if;
  select a.student_id into v_authorized
    from public.wifi_trial_authorizations a
   where a.student_id = new.tester_id
     and a.revoked_at is null
     and a.consented_at is not null
     and a.consent_version = 'wifi-fingerprint-trial-v1'
   for update;
  if v_authorized is null then
    raise exception 'Wi-Fi trial tester authorization and consent are required' using errcode = '42501';
  end if;
  select s.id into v_session
    from public.wifi_trial_sessions s
   where s.id = new.session_id and s.student_id = new.tester_id and s.ended_at is null
   for update;
  if v_session is null then
    raise exception 'Active student-owned Wi-Fi trial session is required' using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists wifi_trial_session_consent_guard on public.wifi_trial_sessions;
create trigger wifi_trial_session_consent_guard before insert on public.wifi_trial_sessions
  for each row execute function public.ivb_wifi_trial_guard_session();
drop trigger if exists wifi_trial_sample_consent_guard on public.wifi_trial_samples;
create trigger wifi_trial_sample_consent_guard before insert on public.wifi_trial_samples
  for each row execute function public.ivb_wifi_trial_guard_sample();

revoke all on function public.ivb_wifi_trial_guard_session() from public, anon, authenticated;
revoke all on function public.ivb_wifi_trial_guard_sample() from public, anon, authenticated;
grant execute on function public.ivb_wifi_trial_guard_session() to service_role;
grant execute on function public.ivb_wifi_trial_guard_sample() to service_role;

alter table public.wifi_trial_authorizations enable row level security;
alter table public.wifi_trial_authorizations force row level security;
alter table public.wifi_trial_sessions enable row level security;
alter table public.wifi_trial_sessions force row level security;
alter table public.wifi_trial_samples enable row level security;
alter table public.wifi_trial_samples force row level security;
revoke all on public.wifi_trial_authorizations, public.wifi_trial_sessions, public.wifi_trial_samples from public, anon, authenticated;
grant all on public.wifi_trial_authorizations, public.wifi_trial_sessions, public.wifi_trial_samples to service_role;
