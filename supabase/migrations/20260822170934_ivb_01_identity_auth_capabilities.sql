-- IVB Smart Attendance — Migration 01
-- Identity, credentials, sessions and the capability model.
--
-- NOTE ON NAMESPACE: this database is shared with an unrelated application.
-- Every object created by IVB migrations is either named per the IVB spec
-- (students, faculty, guest_lectures, ...) or prefixed `ivb_` (helper functions).
-- None of these names collide with the pre-existing tables.

-- ---------------------------------------------------------------------------
-- Shared helper: updated_at maintenance
-- ---------------------------------------------------------------------------
create or replace function public.ivb_set_updated_at()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

comment on function public.ivb_set_updated_at() is
  'Trigger helper. Stamps updated_at from the SERVER clock. Never accepts a client value.';

-- ---------------------------------------------------------------------------
-- students
-- ---------------------------------------------------------------------------
create table public.students (
  id            uuid primary key default gen_random_uuid(),
  roll_number   text not null,
  full_name     text not null,
  department    text,
  class_name    text,
  email         text,
  status        text not null default 'active' check (status in ('active','inactive')),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create unique index students_roll_number_lower_key on public.students (lower(roll_number));
create index students_class_idx on public.students (class_name);

create trigger students_set_updated_at
  before update on public.students
  for each row execute function public.ivb_set_updated_at();

comment on table public.students is
  'Student principals. A student authenticates ONLY by roll number + PIN. '
  'The email column exists for notifications and rosters; it is NEVER a login identifier.';
comment on column public.students.email is
  'Contact address only. The login resolver must never look a student up by this column.';

-- ---------------------------------------------------------------------------
-- faculty  (holds ALL staff; base_role distinguishes teacher from administrator)
-- ---------------------------------------------------------------------------
create table public.faculty (
  id            uuid primary key default gen_random_uuid(),
  full_name     text not null,
  email         text not null,
  staff_code    text unique,
  department    text,
  base_role     text not null default 'faculty' check (base_role in ('faculty','admin')),
  status        text not null default 'active' check (status in ('active','inactive')),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create unique index faculty_email_lower_key on public.faculty (lower(email));

create trigger faculty_set_updated_at
  before update on public.faculty
  for each row execute function public.ivb_set_updated_at();

comment on table public.faculty is
  'ALL staff live here. There is deliberately no separate admins table: one table means '
  'one email namespace and one login branch. base_role = ''admin'' is the only difference '
  'between a teacher and an administrator. Students are never in this table.';
comment on column public.faculty.base_role is
  'Set by migration or by an existing admin only. There is no endpoint anywhere in the '
  'codebase that can promote an account to admin.';

-- ---------------------------------------------------------------------------
-- auth_credentials
-- ---------------------------------------------------------------------------
create table public.auth_credentials (
  id                     uuid primary key default gen_random_uuid(),
  principal_type         text not null check (principal_type in ('student','faculty')),
  principal_id           uuid not null,
  secret_type            text not null check (secret_type in ('PIN','PASSWORD')),
  secret_hash            text,
  must_reset             boolean not null default true,
  totp_secret_encrypted  bytea,
  totp_enrolled_at       timestamptz,
  recovery_codes_hashed  text[],
  failed_attempts        int not null default 0,
  locked_until           timestamptz,
  last_login_at          timestamptz,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  constraint auth_credentials_principal_key unique (principal_type, principal_id),
  constraint auth_credentials_student_uses_pin
    check (principal_type <> 'student' or secret_type = 'PIN')
);

create trigger auth_credentials_set_updated_at
  before update on public.auth_credentials
  for each row execute function public.ivb_set_updated_at();

comment on table public.auth_credentials is
  'Secrets for both principal types. principal_type is only ''student'' or ''faculty'' — '
  '''admin'' is a base_role inside faculty, not a principal type. Service role only.';
comment on column public.auth_credentials.totp_secret_encrypted is
  'Encrypted at rest by the application before it ever reaches this column. Readable only '
  'by the service role. Never returned to any client.';

-- ---------------------------------------------------------------------------
-- app_sessions
-- ---------------------------------------------------------------------------
create table public.app_sessions (
  id                uuid primary key default gen_random_uuid(),
  token_hash        text not null unique,
  principal_type    text not null check (principal_type in ('student','faculty')),
  principal_id      uuid not null,
  is_pending_2fa    boolean not null default false,
  authenticated_at  timestamptz,
  expires_at        timestamptz not null,
  revoked_at        timestamptz,
  user_agent        text,
  ip_hash           text,
  created_at        timestamptz not null default now()
);

create index app_sessions_principal_idx on public.app_sessions (principal_type, principal_id);
create index app_sessions_expiry_idx on public.app_sessions (expires_at) where revoked_at is null;

comment on table public.app_sessions is
  'Stores WHO is logged in. It must NEVER store what they are allowed to do. '
  'base_role and capabilities are resolved from their own tables on every request so a '
  'revoke takes effect on the very next request with no re-login.';
comment on column public.app_sessions.token_hash is
  'SHA-256 of the opaque session token. The raw token lives in the httpOnly cookie and nowhere else.';
comment on column public.app_sessions.is_pending_2fa is
  'true = this session may reach the 2FA endpoints and nothing else. Enforced in middleware.';

-- ---------------------------------------------------------------------------
-- capabilities  (lookup)
-- ---------------------------------------------------------------------------
create table public.capabilities (
  code          text primary key,
  label         text not null,
  description   text not null,
  is_grantable  boolean not null default true,
  sort_order    int not null default 0
);

comment on table public.capabilities is
  'The fixed set of switchable admin-dashboard permissions. MANAGE_FACULTY and '
  'MANAGE_STAFF_ACCESS are seeded with is_grantable = false: whoever holds either one '
  'could manufacture a full admin. Do not make them grantable.';

-- ---------------------------------------------------------------------------
-- capability_grants
-- ---------------------------------------------------------------------------
create table public.capability_grants (
  id               uuid primary key default gen_random_uuid(),
  faculty_id       uuid not null references public.faculty(id) on delete cascade,
  capability_code  text not null references public.capabilities(code) on delete restrict,
  granted_by       uuid not null references public.faculty(id) on delete restrict,
  granted_at       timestamptz not null default now(),
  revoked_by       uuid references public.faculty(id) on delete restrict,
  revoked_at       timestamptz,
  constraint capability_grants_revocation_coherent
    check ((revoked_at is null) = (revoked_by is null))
);

create unique index capability_grants_active_key
  on public.capability_grants (faculty_id, capability_code)
  where revoked_at is null;

create index capability_grants_faculty_idx on public.capability_grants (faculty_id) where revoked_at is null;

comment on table public.capability_grants is
  'Append-oriented. A revoke sets revoked_at; rows are never deleted, so the history of '
  'who could do what, and when, survives. Students are structurally excluded because '
  'faculty_id is a foreign key into faculty — no crafted payload can grant to a student.';

-- ---------------------------------------------------------------------------
-- login_attempts  (backs the rate limits)
-- ---------------------------------------------------------------------------
create table public.login_attempts (
  id               uuid primary key default gen_random_uuid(),
  identifier_hash  text not null,
  ip_hash          text,
  outcome          text not null check (outcome in (
                     'SUCCESS','INVALID','LOCKED','RATE_LIMITED',
                     'SET_SECRET_REQUIRED','ENROL_2FA_REQUIRED',
                     'TWO_FACTOR_REQUIRED','TWO_FACTOR_FAILED')),
  occurred_at      timestamptz not null default now()
);

create index login_attempts_identifier_idx on public.login_attempts (identifier_hash, occurred_at desc);
create index login_attempts_ip_idx on public.login_attempts (ip_hash, occurred_at desc);

comment on table public.login_attempts is
  'Rate-limit ledger. Stores a keyed hash of the identifier, never the raw roll number or email.';;
