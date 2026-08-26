-- IVB Smart Attendance — Migration 02
-- Lectures, attendance sessions, verified intervals, audit surfaces.

-- ---------------------------------------------------------------------------
-- guest_lectures
-- ---------------------------------------------------------------------------
create table public.guest_lectures (
  id                            uuid primary key default gen_random_uuid(),
  title                         text not null,
  description                   text,
  faculty_id                    uuid references public.faculty(id) on delete restrict,
  start_at                      timestamptz not null,
  end_at                        timestamptz not null,
  lunch_start_at                timestamptz,
  lunch_end_at                  timestamptz,
  attendance_threshold          numeric not null default 75
                                  check (attendance_threshold > 0 and attendance_threshold <= 100),
  status                        text not null default 'SCHEDULED'
                                  check (status in ('SCHEDULED','ACTIVE','LUNCH_BREAK','COMPLETED','CANCELLED')),
  started_at                    timestamptz,
  stopped_at                    timestamptz,
  require_network_verification  boolean not null default false,
  require_face_verification     boolean not null default false,
  created_at                    timestamptz not null default now(),
  updated_at                    timestamptz not null default now(),
  constraint guest_lectures_window       check (end_at > start_at),
  constraint guest_lectures_lunch_window check (
    (lunch_start_at is null and lunch_end_at is null)
    or (lunch_start_at is not null and lunch_end_at is not null
        and lunch_start_at >= start_at
        and lunch_end_at   <= end_at
        and lunch_end_at   >  lunch_start_at)
  ),
  -- Guards the denominator: a late "stop" must never inflate countable_total and
  -- retroactively punish students. The stop endpoint writes least(now(), end_at).
  constraint guest_lectures_stop_within_window check (stopped_at is null or stopped_at <= end_at)
);

create index guest_lectures_faculty_idx on public.guest_lectures (faculty_id);
create index guest_lectures_window_idx  on public.guest_lectures (start_at, end_at);
create index guest_lectures_status_idx  on public.guest_lectures (status);

create trigger guest_lectures_set_updated_at
  before update on public.guest_lectures
  for each row execute function public.ivb_set_updated_at();

comment on table public.guest_lectures is
  'A lecture is bounded by ABSOLUTE INSTANTS, not times-of-day. This removes date and DST '
  'ambiguity and makes a multi-day lecture trivial.';
comment on column public.guest_lectures.stopped_at is
  'Set when faculty stops early. Moves effective_end, so the denominator shrinks with it and '
  'nobody is punished for a lecture that was cut short. Constrained to <= end_at.';
comment on column public.guest_lectures.require_network_verification is
  'Phase 6. While the NETWORK module is unimplemented it returns NOT_ENABLED — never a synthetic PASS.';
comment on column public.guest_lectures.require_face_verification is
  'Phase 7. While the FACE module is unimplemented it returns NOT_ENABLED — never a synthetic PASS.';

-- ---------------------------------------------------------------------------
-- attendance_sessions
-- ---------------------------------------------------------------------------
create table public.attendance_sessions (
  id                     uuid primary key default gen_random_uuid(),
  guest_lecture_id       uuid not null references public.guest_lectures(id) on delete cascade,
  student_id             uuid not null references public.students(id) on delete restrict,
  status                 text not null default 'NOT_STARTED'
                           check (status in ('NOT_STARTED','COUNTING','PAUSED','LUNCH_BREAK',
                                             'THRESHOLD_REACHED','COMPLETED_PRESENT','COMPLETED_ABSENT')),
  verified_seconds       int not null default 0 check (verified_seconds >= 0),
  attendance_percentage  numeric(5,2) not null default 0,
  result                 text check (result in ('PRESENT','ABSENT')),
  started_at             timestamptz,
  completed_at           timestamptz,
  last_computed_at       timestamptz,
  is_final               boolean not null default false,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  constraint attendance_sessions_one_per_student unique (guest_lecture_id, student_id)
);

create index attendance_sessions_lecture_idx on public.attendance_sessions (guest_lecture_id);
create index attendance_sessions_student_idx on public.attendance_sessions (student_id);

create trigger attendance_sessions_set_updated_at
  before update on public.attendance_sessions
  for each row execute function public.ivb_set_updated_at();

comment on table public.attendance_sessions is
  'One student''s participation record for one lecture. Exactly one per (student, lecture).';
comment on column public.attendance_sessions.verified_seconds is
  'A CACHE for fast reads. The intervals are the truth. recompute_attendance_session() must be '
  'able to rebuild this column from the intervals alone, and a test proves that it does.';

-- ---------------------------------------------------------------------------
-- attendance_intervals
-- ---------------------------------------------------------------------------
create table public.attendance_intervals (
  id                       uuid primary key default gen_random_uuid(),
  attendance_session_id    uuid not null references public.attendance_sessions(id) on delete cascade,
  start_time               timestamptz not null,
  end_time                 timestamptz,
  last_heartbeat_at        timestamptz not null,
  closed_reason            text check (closed_reason in
                             ('PUNCH_OUT','VERIFICATION_LOST','HEARTBEAT_TIMEOUT',
                              'LUNCH_START','SESSION_END','SWEEPER')),
  verification_method      text not null,
  verification_status      text not null check (verification_status in ('PASS','FAIL','NOT_ENABLED')),
  client_ip_hash           text,
  device_fingerprint_hash  text,
  created_at               timestamptz not null default now(),
  constraint attendance_intervals_ordered check (end_time is null or end_time > start_time),
  constraint attendance_intervals_closed_has_reason check (end_time is null or closed_reason is not null)
);

-- At most one open interval per session. Enforced by the DATABASE, not by application code:
-- this is what makes two concurrent punch-ins impossible.
create unique index attendance_intervals_one_open_key
  on public.attendance_intervals (attendance_session_id)
  where end_time is null;

create index attendance_intervals_session_start_idx
  on public.attendance_intervals (attendance_session_id, start_time);

comment on table public.attendance_intervals is
  'A contiguous span of SERVER-VERIFIED presence. Duration is never a stored column — it is '
  'always derived, so it can never drift from the timestamps.';
comment on column public.attendance_intervals.last_heartbeat_at is
  'The last instant the server itself confirmed presence. An open interval is credited only up '
  'to this value: effective_interval_end = coalesce(end_time, last_heartbeat_at). This single '
  'rule is what makes over-crediting impossible. Do not weaken it.';
comment on column public.attendance_intervals.device_fingerprint_hash is
  'Audit signal only. Never an input to any attendance calculation.';

-- ---------------------------------------------------------------------------
-- verification_events  (append-only)
-- ---------------------------------------------------------------------------
create table public.verification_events (
  id                     uuid primary key default gen_random_uuid(),
  attendance_session_id  uuid references public.attendance_sessions(id) on delete cascade,
  event_type             text not null check (event_type in (
                           'PUNCH_IN','PUNCH_OUT','HEARTBEAT_OK','HEARTBEAT_TIMEOUT',
                           'VERIFICATION_LOST','VERIFICATION_RESTORED','LUNCH_START','LUNCH_END',
                           'CLOCK_SKEW','TAMPER_ATTEMPT','SESSION_END')),
  verification_method    text,
  status                 text not null,
  reason                 text,
  occurred_at            timestamptz not null default now(),
  metadata               jsonb
);

create index verification_events_session_idx on public.verification_events (attendance_session_id, occurred_at desc);
create index verification_events_type_idx    on public.verification_events (event_type, occurred_at desc);

comment on table public.verification_events is
  'Append-only. Client-supplied clock readings and fingerprints live in metadata and are used '
  'for audit only — they never enter a calculation.';

-- ---------------------------------------------------------------------------
-- allowed_networks  (Phase 6)
-- ---------------------------------------------------------------------------
create table public.allowed_networks (
  id          uuid primary key default gen_random_uuid(),
  label       text not null,
  cidr        cidr not null,
  is_active   boolean not null default true,
  created_by  uuid references public.faculty(id) on delete set null,
  created_at  timestamptz not null default now()
);

comment on table public.allowed_networks is
  'Campus CIDR allowlist read by the NETWORK verification module in Phase 6. '
  'HONEST LIMITATION: every student on campus shares one public IP, so a match proves the '
  'REQUEST came from campus — it proves nothing about which person is in the hall. It is a '
  'coarse gate, not proof of presence. Identity assurance is the FACE module''s job.';

-- ---------------------------------------------------------------------------
-- face_templates  (Phase 7 — defined now, deliberately left empty)
-- ---------------------------------------------------------------------------
create table public.face_templates (
  id             uuid primary key default gen_random_uuid(),
  student_id     uuid not null references public.students(id) on delete cascade,
  embedding      bytea not null,
  model_version  text not null,
  registered_at  timestamptz not null default now(),
  is_active      boolean not null default true
);

create index face_templates_student_idx on public.face_templates (student_id) where is_active;

comment on table public.face_templates is
  'Phase 7. Embeddings only — raw images are not retained. Biometric data: service role only, '
  'consent captured at registration. Do not populate this table before Phase 7.';

-- ---------------------------------------------------------------------------
-- audit_logs  (append-only)
-- ---------------------------------------------------------------------------
create table public.audit_logs (
  id           uuid primary key default gen_random_uuid(),
  actor_type   text check (actor_type in ('student','faculty','system')),
  actor_id     uuid,
  action       text not null,
  entity_type  text,
  entity_id    uuid,
  before       jsonb,
  after        jsonb,
  occurred_at  timestamptz not null default now()
);

create index audit_logs_entity_idx on public.audit_logs (entity_type, entity_id, occurred_at desc);
create index audit_logs_actor_idx  on public.audit_logs (actor_type, actor_id, occurred_at desc);

comment on table public.audit_logs is
  'Append-only. Every faculty or admin mutation of attendance data, and every capability '
  'grant or revoke, writes a row here. Attendance corrections are new rows plus an audit '
  'entry — never a delete and never a back-date.';;
