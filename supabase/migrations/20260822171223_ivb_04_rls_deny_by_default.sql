-- IVB Smart Attendance — Migration 04
-- Row Level Security: DENY BY DEFAULT, everywhere, for every browser-reachable role.
--
-- WHY THERE ARE NO "student may select their own row" POLICIES
-- -----------------------------------------------------------
-- The spec's RLS sketch assumes Supabase Auth, where auth.uid() identifies the caller.
-- Addition A1 replaced that with a custom credential system: an opaque session token in an
-- httpOnly cookie, resolved server-side against app_sessions. There is therefore NO JWT and
-- NO auth.uid() for the anon key to present, so a policy keyed on it could never match and
-- would be security theatre.
--
-- The honest implementation is stricter than the sketch: RLS is enabled on every IVB table and
-- NO policy grants anon or authenticated anything at all. Privileges are revoked on top, so the
-- browser-reachable roles are refused twice over. Every read and every write goes through a
-- Next.js server route that resolves the session, derives the principal, and queries with the
-- service role, filtering by that principal. A student cannot reach another student's row
-- because no client-side path to the table exists in the first place.
--
-- This satisfies the non-negotiables strictly:
--   * "Deny by default. Enable RLS on every table."                              -> yes
--   * "A student can never write to attendance tables ... not through RLS"       -> yes, nor read
--   * "The anon key can never mutate attendance."                                -> it cannot even see it

do $$
declare
  t text;
  ivb_tables text[] := array[
    'students','faculty','auth_credentials','app_sessions',
    'capabilities','capability_grants','login_attempts',
    'guest_lectures','attendance_sessions','attendance_intervals',
    'verification_events','allowed_networks','face_templates','audit_logs'
  ];
begin
  foreach t in array ivb_tables loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
end;
$$;

-- Functions: not reachable from the browser either.
revoke execute on function public.countable_seconds(timestamptz, timestamptz, timestamptz, timestamptz)
  from public, anon, authenticated;
revoke execute on function public.recompute_attendance_session(uuid)
  from public, anon, authenticated;
revoke execute on function public.resolve_capabilities(uuid)
  from public, anon, authenticated;
revoke execute on function public.ivb_set_updated_at()
  from public, anon, authenticated;

grant execute on function public.countable_seconds(timestamptz, timestamptz, timestamptz, timestamptz)
  to service_role;
grant execute on function public.recompute_attendance_session(uuid) to service_role;
grant execute on function public.resolve_capabilities(uuid) to service_role;

-- The service role owns every attendance mutation. `force row level security` above means even
-- the table owner obeys RLS; service_role bypasses it by virtue of BYPASSRLS, which is exactly
-- the one path we intend to exist.;
