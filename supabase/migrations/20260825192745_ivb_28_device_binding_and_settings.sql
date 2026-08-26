-- IVB Smart Attendance — Migration 28
-- Phase 7, part one: device binding, and the switches staff can flip.
--
-- Nothing here touches the attendance engine. Device binding is a gate on LOGIN; the
-- accrual rules are unchanged.

-- ---------------------------------------------------------------------------
-- Which device a session was created on, and why a session ended
-- ---------------------------------------------------------------------------
alter table public.app_sessions
  add column if not exists device_fingerprint_hash text;

alter table public.app_sessions
  add column if not exists revoked_reason text
    check (revoked_reason is null or revoked_reason in
           ('LOGOUT', 'DEVICE_REBIND', 'STAFF_REVOKED', 'SUPERSEDED'));

comment on column public.app_sessions.revoked_reason is
  'Why the session ended. LOGOUT means the student chose to sign out, which is the only
   reason that can cost them a re-login under the ONCE_PER_DAY policy — an expiry or a
   staff action must never be mistaken for a deliberate exit.';

-- ---------------------------------------------------------------------------
-- One active device per student
-- ---------------------------------------------------------------------------
create table public.student_devices (
  id                      uuid primary key default gen_random_uuid(),
  student_id              uuid not null references public.students(id) on delete cascade,
  device_fingerprint_hash text not null,
  label                   text,
  bound_at                timestamptz not null default now(),
  revoked_at              timestamptz,
  revoked_by              uuid references public.faculty(id),
  constraint student_devices_revoke_coherent
    check (revoked_by is null or revoked_at is not null)
);

comment on table public.student_devices is
  'One active row per student is the bound device. Revocation is a timestamp, never a
   delete, so "which device was this attendance taken on" stays answerable.

   HONEST LIMITATION: a fingerprint is a convenience binding, not a security boundary. It
   is spoofable, and clearing browser storage defeats it. It raises the cost of lending an
   account to a friend; it does not make it impossible. Face verification is what actually
   establishes who is present.';

create unique index student_devices_one_active
  on public.student_devices (student_id) where revoked_at is null;

create index student_devices_lookup
  on public.student_devices (student_id, device_fingerprint_hash) where revoked_at is null;

-- ---------------------------------------------------------------------------
-- Requests to move to a new device, or to sign back in after signing out
-- ---------------------------------------------------------------------------
create table public.device_rebind_requests (
  id                      uuid primary key default gen_random_uuid(),
  student_id              uuid not null references public.students(id) on delete cascade,
  device_fingerprint_hash text not null,
  requested_user_agent    text,
  reason                  text,
  -- Why the student is blocked: a different device, or a re-login the policy forbids.
  kind                    text not null default 'DEVICE_CHANGE'
                            check (kind in ('DEVICE_CHANGE', 'RELOGIN')),
  status                  text not null default 'PENDING'
                            check (status in ('PENDING','APPROVED','DENIED','CANCELLED')),
  requested_at            timestamptz not null default now(),
  decided_by              uuid references public.faculty(id),
  decided_at              timestamptz,
  decision_note           text,
  seq                     bigserial not null,
  constraint device_rebind_decided_coherent
    check ((status = 'PENDING') = (decided_at is null))
);

comment on table public.device_rebind_requests is
  'Append-oriented. A student locked out of their account raises one of these; staff
   approve or deny. Never edit a decided row — a re-request is a new row.';

create unique index device_rebind_one_open
  on public.device_rebind_requests (student_id) where status = 'PENDING';

create index device_rebind_queue
  on public.device_rebind_requests (status, requested_at desc);

-- ---------------------------------------------------------------------------
-- The capability that gates approval
-- ---------------------------------------------------------------------------
insert into public.capabilities (code, label, description, is_grantable, sort_order)
values (
  'APPROVE_DEVICE_REBIND',
  'Approve device changes',
  'Approve a student''s request to sign in from a new device, or to sign back in after '
  'signing out. Deliberately separate from Manage students: approving a rebind moves a '
  'student''s account onto someone else''s hardware, so it is an impersonation lever in '
  'the same class as Reset student PIN.',
  true,
  (select coalesce(max(sort_order), 0) + 10 from public.capabilities)
)
on conflict (code) do nothing;

-- ---------------------------------------------------------------------------
-- Settings staff can flip
--
-- These are POLICY, not code. A college that finds ONCE_PER_DAY too strict on a Monday
-- morning should be able to loosen it without a deployment.
-- ---------------------------------------------------------------------------
create table public.app_settings (
  key         text primary key,
  value       jsonb not null,
  label       text not null,
  description text not null,
  updated_at  timestamptz not null default now(),
  updated_by  uuid references public.faculty(id)
);

comment on table public.app_settings is
  'Operational switches, changeable by an administrator without a deploy. Every change
   writes an audit_logs row — a setting that silently loosened a rule is indistinguishable
   from a bug when someone asks why attendance looks wrong.';

insert into public.app_settings (key, value, label, description) values
  (
    'student_relogin_policy',
    '"DEVICE_CHANGE_ONLY"'::jsonb,
    'When a student needs staff approval to sign in',
    'DEVICE_CHANGE_ONLY — only a different device needs approval; signing out and back in '
    'on the same device is free. ONCE_PER_DAY — after a deliberate sign-out, the student '
    'needs staff approval to sign in again that day. ANY_RELOGIN — every sign-in after the '
    'first needs approval. Stricter settings turn a flat battery or a cleared cookie into a '
    'staff queue, and do not add security: it is the DEVICE that shows an account is not '
    'being lent out, not the session.'
  ),
  (
    'student_mobile_only',
    'false'::jsonb,
    'Students may only sign in from a phone',
    'Refuses student sign-in from a desktop browser. HONEST LIMITATION: this reads the '
    'user-agent, which any browser can change in two clicks of its developer tools. It is a '
    'guard against the casual case, not a control a determined student cannot walk past.'
  )
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------
-- Everything service-role only, like auth_credentials and face_templates.
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['student_devices', 'device_rebind_requests', 'app_settings'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
end;
$$;

revoke all on sequence public.device_rebind_requests_seq_seq from anon, authenticated;
grant usage, select on sequence public.device_rebind_requests_seq_seq to service_role;;
