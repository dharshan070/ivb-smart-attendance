-- IVB Migration 44: vendor-neutral campus presence metadata and calibration.
-- Prepared locally only. Do not apply to production without an approved migration window.

create table if not exists public.presence_controllers (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  vendor text not null check (vendor in ('radius', 'unifi', 'omada', 'meraki', 'aruba', 'mikrotik', 'cisco', 'other')),
  mode text not null check (mode in ('push', 'poll')),
  enabled boolean not null default false,
  config jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.campus_zones (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  kind text not null check (kind in ('classroom', 'lecture_hall', 'corridor', 'cafeteria', 'library', 'parking', 'entrance', 'excluded', 'other')),
  floor_label text,
  attendance_eligible boolean not null default false,
  created_at timestamptz not null default now(),
  unique (name, floor_label)
);

create table if not exists public.presence_access_points (
  id uuid primary key default gen_random_uuid(),
  controller_id uuid references public.presence_controllers(id) on delete restrict,
  zone_id uuid references public.campus_zones(id) on delete restrict,
  label text not null,
  bssid macaddr not null unique,
  ssid text not null,
  enabled boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists public.student_network_identities (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.students(id) on delete restrict,
  identity_kind text not null check (identity_kind in ('network_username', 'device_mac')),
  identity_hash text not null unique,
  verified_at timestamptz,
  verified_by uuid references public.faculty(id) on delete set null,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  check (identity_hash ~ '^[0-9a-f]{64}$')
);
create unique index if not exists student_network_identity_active_student
  on public.student_network_identities(student_id) where revoked_at is null;

create table if not exists public.wifi_fingerprint_samples (
  id uuid primary key default gen_random_uuid(),
  zone_id uuid not null references public.campus_zones(id) on delete restrict,
  location_label text not null,
  measurement_source text not null check (measurement_source in ('manual', 'phone', 'controller')),
  captured_at timestamptz not null,
  measurements jsonb not null check (jsonb_typeof(measurements) = 'array'),
  device_category text,
  notes text,
  created_by uuid references public.faculty(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists wifi_fingerprint_zone_time on public.wifi_fingerprint_samples(zone_id, captured_at desc);

create table if not exists public.presence_observations (
  id uuid primary key default gen_random_uuid(),
  controller_id uuid not null references public.presence_controllers(id) on delete restrict,
  event_id text not null,
  identity_hash text not null check (identity_hash ~ '^[0-9a-f]{64}$'),
  access_point_id uuid references public.presence_access_points(id) on delete restrict,
  event_type text not null check (event_type in ('ASSOCIATED', 'STILL_ASSOCIATED', 'DISASSOCIATED')),
  observed_at timestamptz not null,
  received_at timestamptz not null default now(),
  rssi_dbm smallint check (rssi_dbm between -120 and 0),
  source_on_campus boolean not null default false,
  payload_digest text not null,
  unique (controller_id, event_id)
);
create index if not exists presence_observations_identity_time on public.presence_observations(identity_hash, received_at desc);

create table if not exists public.presence_ingest_rate_buckets (
  controller_id uuid not null references public.presence_controllers(id) on delete cascade,
  window_minute bigint not null,
  accepted_requests integer not null default 0 check (accepted_requests >= 0),
  primary key (controller_id, window_minute)
);

-- Atomic, per-controller minute bucket. Only service_role may consume a bucket.
create or replace function public.ivb_presence_consume_ingest_limit(
  p_controller_id uuid,
  p_window_minute bigint,
  p_max_requests integer
) returns boolean
language plpgsql
set search_path = ''
as $$
declare v_count integer;
begin
  if p_max_requests < 1 then return false; end if;
  insert into public.presence_ingest_rate_buckets as bucket(controller_id, window_minute, accepted_requests)
  values (p_controller_id, p_window_minute, 1)
  on conflict (controller_id, window_minute) do update
    set accepted_requests = bucket.accepted_requests + 1
    where bucket.accepted_requests < p_max_requests
  returning accepted_requests into v_count;
  if mod(p_window_minute, 5) = 0 then
    delete from public.presence_ingest_rate_buckets where window_minute < p_window_minute - 5;
  end if;
  return v_count is not null;
end;
$$;
revoke all on function public.ivb_presence_consume_ingest_limit(uuid,bigint,integer) from public, anon, authenticated;
grant execute on function public.ivb_presence_consume_ingest_limit(uuid,bigint,integer) to service_role;

create table if not exists public.presence_controller_health (
  id uuid primary key default gen_random_uuid(),
  controller_id uuid not null references public.presence_controllers(id) on delete restrict,
  event_id text not null,
  checked_at timestamptz not null default now(),
  healthy boolean not null,
  detail_code text,
  unique (controller_id, event_id)
);
create index if not exists presence_controller_health_latest on public.presence_controller_health(controller_id, checked_at desc);

-- Network attendance is opt-in per lecture and cannot be selected without a mapped zone.
-- Existing lectures stay on the original client-heartbeat source.
alter table public.guest_lectures
  add column if not exists attendance_source text not null default 'CLIENT'
    check (attendance_source in ('CLIENT', 'NETWORK')),
  add column if not exists presence_zone_id uuid references public.campus_zones(id) on delete restrict;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'guest_lectures_network_zone_required') then
    alter table public.guest_lectures add constraint guest_lectures_network_zone_required
      check (attendance_source = 'CLIENT' or presence_zone_id is not null);
  end if;
end $$;
create index if not exists guest_lectures_network_presence_idx
  on public.guest_lectures(presence_zone_id, start_at, end_at)
  where attendance_source = 'NETWORK';

create or replace function public.ivb_active_lecture(p_student_id uuid)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare l record; v_effective_end timestamptz; v_total int; v_faculty text;
begin
  if not exists (select 1 from public.students where id = p_student_id and status = 'active') then
    return jsonb_build_object('lecture', null);
  end if;
  select * into l from public.guest_lectures
   where status in ('SCHEDULED', 'ACTIVE', 'LUNCH_BREAK')
     and now() >= start_at and now() < coalesce(stopped_at, end_at)
   order by start_at limit 1;
  if not found then return jsonb_build_object('lecture', null); end if;
  v_effective_end := coalesce(l.stopped_at, l.end_at);
  v_total := public.countable_seconds(l.start_at, v_effective_end, l.lunch_start_at, l.lunch_end_at);
  select f.full_name into v_faculty from public.faculty f where f.id = l.faculty_id;
  return jsonb_build_object('lecture', jsonb_build_object(
    'id', l.id, 'title', l.title, 'description', l.description, 'faculty_name', v_faculty,
    'start_at', l.start_at, 'end_at', l.end_at, 'effective_end', v_effective_end,
    'lunch_start_at', l.lunch_start_at, 'lunch_end_at', l.lunch_end_at,
    'attendance_threshold', l.attendance_threshold, 'status', l.status,
    'countable_total_seconds', v_total,
    'required_seconds', ceil(v_total * l.attendance_threshold / 100.0)::int,
    'require_network_verification', l.require_network_verification,
    'require_face_verification', l.require_face_verification,
    'attendance_source', l.attendance_source, 'presence_zone_id', l.presence_zone_id,
    'server_time', now()
  ));
end;
$$;

do $$ declare t text; begin
  foreach t in array array['presence_controllers','campus_zones','presence_access_points','student_network_identities','wifi_fingerprint_samples','presence_observations','presence_controller_health','presence_ingest_rate_buckets'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
end $$;
