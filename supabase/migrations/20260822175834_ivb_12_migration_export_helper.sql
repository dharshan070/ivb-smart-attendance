-- IVB Smart Attendance — Migration 12
-- Let the repository hold a copy of its own migrations.
--
-- Migrations are applied through the Supabase MCP, which records them in
-- supabase_migrations.schema_migrations — a schema PostgREST does not expose, so no client
-- can read it directly. This service-role-only function lets `npm run migrations:dump`
-- write them back into supabase/migrations/*.sql, so the schema's history lives in version
-- control next to the code that depends on it rather than only in the platform.

create or replace function public.ivb_export_migrations()
returns table (version text, name text, statements text[])
language sql
stable
security definer
set search_path = ''
as $$
  select m.version, m.name, m.statements
    from supabase_migrations.schema_migrations m
   where m.name like 'ivb_%'
   order by m.version;
$$;

comment on function public.ivb_export_migrations() is
  'Read-only export of this application''s own migrations, for dumping into the repo.
   SECURITY DEFINER because supabase_migrations is not readable by the calling role;
   EXECUTE is revoked from every browser-reachable role, so only the server can call it.';

revoke execute on function public.ivb_export_migrations() from public, anon, authenticated;
grant execute on function public.ivb_export_migrations() to service_role;;
