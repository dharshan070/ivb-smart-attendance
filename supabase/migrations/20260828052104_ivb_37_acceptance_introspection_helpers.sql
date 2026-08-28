-- IVB Smart Attendance — Migration 37
-- Three read-only catalogue helpers, so the acceptance suite can check properties of the
-- SCHEMA rather than of a list somebody remembered to update.
--
-- The distinction matters. The RLS leak test used to enumerate eight tables by name; six
-- Phase 7 tables were added afterwards — including face_templates and student_devices, the
-- two most sensitive in the system — and none of them joined the list. A test that
-- discovers its own subjects cannot rot that way.
--
-- These read pg_catalog only. They return no application data, and they are service_role
-- only like everything else here.

-- ---------------------------------------------------------------------------
-- Every table in public, with its row-level-security posture.
-- ---------------------------------------------------------------------------
create or replace function public.ivb_public_tables()
returns table (table_name text, rls_enabled boolean, rls_forced boolean, policies integer)
language sql
stable
set search_path = ''
as $$
  select c.relname::text,
         c.relrowsecurity,
         c.relforcerowsecurity,
         (select count(*)::integer from pg_catalog.pg_policy p where p.polrelid = c.oid)
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind = 'r'
   order by c.relname;
$$;

comment on function public.ivb_public_tables() is
  'Catalogue only. Lets the acceptance suite discover which tables exist rather than trust a
   hand-maintained list that six Phase 7 tables were already missing from.';

-- ---------------------------------------------------------------------------
-- How many definitions a function name has.
--
-- One is correct for countable_seconds. Two means an overload — which is how migration 33
-- broke ivb_record_face_check, and how a nine-argument call became ambiguous.
-- ---------------------------------------------------------------------------
create or replace function public.ivb_function_count(p_name text)
returns integer
language sql
stable
set search_path = ''
as $$
  select count(*)::integer
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = p_name;
$$;

-- ---------------------------------------------------------------------------
-- Any timestamp column that forgot its time zone.
--
-- CLAUDE.md: every timestamp column is timestamptz, stored in UTC. A `timestamp without
-- time zone` would be read back as whatever the reading session's zone happened to be,
-- which for attendance means a student's earned time changing depending on who looked.
-- ---------------------------------------------------------------------------
create or replace function public.ivb_naive_timestamp_columns()
returns table (qualified text, column_type text)
language sql
stable
set search_path = ''
as $$
  select (c.relname || '.' || a.attname)::text,
         pg_catalog.format_type(a.atttypid, a.atttypmod)::text
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    join pg_catalog.pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
   where n.nspname = 'public'
     and c.relkind = 'r'
     -- IVB's own tables: forced RLS with no policies is the posture nothing else here has.
     and c.relforcerowsecurity
     and a.atttypid = 'timestamp without time zone'::regtype
   order by 1;
$$;

do $$
declare fn text;
begin
  foreach fn in array array[
    'public.ivb_public_tables()',
    'public.ivb_function_count(text)',
    'public.ivb_naive_timestamp_columns()'
  ] loop
    execute format('revoke execute on function %s from public, anon, authenticated', fn);
    execute format('grant execute on function %s to service_role', fn);
  end loop;
end $$;;
