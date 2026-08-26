-- IVB Smart Attendance — Migration 17
-- The Phase 6 gate, executable.
--
-- Temporarily deactivates any real ranges so the "nothing configured" case can be proven,
-- then restores them. The whole function is one transaction, so a raised exception rolls
-- the restore in automatically.

create or replace function public.ivb_test_network_verification()
returns table (name text, expected text, actual text, verdict text)
language plpgsql
set search_path = ''
as $$
declare
  v_admin   uuid;
  v_teacher uuid;
  v_net     uuid;
  v_res     jsonb;
  v_saved   uuid[];
begin
  insert into public.faculty (full_name, email, base_role)
  values ('Net Admin', 'zz-net-admin@ivb.invalid', 'admin') returning id into v_admin;
  insert into public.faculty (full_name, email)
  values ('Net Teacher', 'zz-net-teacher@ivb.invalid') returning id into v_teacher;

  -- Park any genuinely-configured ranges for the duration of the test.
  select coalesce(array_agg(id), '{}') into v_saved
    from public.allowed_networks where is_active;
  update public.allowed_networks set is_active = false where id = any (v_saved);

  -- ===== Nothing configured =============================================
  v_res := public.ivb_ip_on_campus('10.1.2.3');
  name := 'an empty allowlist is NOT a pass — a misconfigured lecture fails closed';
  expected := 'configured=false, on_campus=false';
  actual := 'configured=' || (v_res->>'configured') || ', on_campus=' || (v_res->>'on_campus');
  verdict := case when not (v_res->>'configured')::boolean
                   and not (v_res->>'on_campus')::boolean then 'PASS' else 'FAIL' end;
  return next;

  -- ===== Authorization ==================================================
  v_res := public.ivb_create_network(v_teacher, 'Sneaky', '0.0.0.0/0');
  name := 'a teacher without MANAGE_NETWORKS cannot add a range';
  expected := 'ok=false, FORBIDDEN';
  actual := 'ok=' || (v_res->>'ok') || ', ' || coalesce(v_res->>'error', 'none');
  verdict := case when not (v_res->>'ok')::boolean and v_res->>'error' = 'FORBIDDEN'
             then 'PASS' else 'FAIL' end;
  return next;

  v_res := public.ivb_create_network(v_admin, 'Everything', '0.0.0.0/0');
  name := 'even an admin cannot allowlist the entire internet';
  expected := 'ok=false, TOO_BROAD';
  actual := 'ok=' || (v_res->>'ok') || ', ' || coalesce(v_res->>'error', 'none');
  verdict := case when not (v_res->>'ok')::boolean and v_res->>'error' = 'TOO_BROAD'
             then 'PASS' else 'FAIL' end;
  return next;

  v_res := public.ivb_create_network(v_admin, 'Campus', 'not-an-address');
  name := 'a malformed range is refused with a usable message';
  expected := 'ok=false, BAD_CIDR';
  actual := 'ok=' || (v_res->>'ok') || ', ' || coalesce(v_res->>'error', 'none');
  verdict := case when not (v_res->>'ok')::boolean and v_res->>'error' = 'BAD_CIDR'
             then 'PASS' else 'FAIL' end;
  return next;

  -- ===== The check ======================================================
  v_res := public.ivb_create_network(v_admin, 'ZZ Test Campus', '10.20.0.0/16');
  v_net := (v_res->>'id')::uuid;
  name := 'an admin adds the campus range';
  expected := 'ok=true';
  actual := 'ok=' || (v_res->>'ok');
  verdict := case when (v_res->>'ok')::boolean then 'PASS' else 'FAIL' end;
  return next;

  v_res := public.ivb_ip_on_campus('10.20.5.9');
  name := 'a request from inside the range is on campus';
  expected := 'on_campus=true, matched=ZZ Test Campus';
  actual := 'on_campus=' || (v_res->>'on_campus') || ', matched=' || coalesce(v_res->>'matched', 'none');
  verdict := case when (v_res->>'on_campus')::boolean
                   and v_res->>'matched' = 'ZZ Test Campus' then 'PASS' else 'FAIL' end;
  return next;

  v_res := public.ivb_ip_on_campus('203.0.113.7');
  name := 'a request from outside it is not';
  expected := 'on_campus=false';
  actual := 'on_campus=' || (v_res->>'on_campus');
  verdict := case when not (v_res->>'on_campus')::boolean then 'PASS' else 'FAIL' end;
  return next;

  v_res := public.ivb_ip_on_campus('::ffff:10.20.5.9');
  name := 'an IPv4-mapped IPv6 address still matches the IPv4 range';
  expected := 'on_campus=true';
  actual := 'on_campus=' || (v_res->>'on_campus');
  verdict := case when (v_res->>'on_campus')::boolean then 'PASS' else 'FAIL' end;
  return next;

  v_res := public.ivb_ip_on_campus('10.20.5.9:51234');
  name := 'a proxy that appends a port does not break the match';
  expected := 'on_campus=true';
  actual := 'on_campus=' || (v_res->>'on_campus');
  verdict := case when (v_res->>'on_campus')::boolean then 'PASS' else 'FAIL' end;
  return next;

  -- ===== Nothing a client could send can force a pass ====================
  name := 'no crafted value passes the check';
  expected := 'all false';
  actual := (
    select string_agg(coalesce((public.ivb_ip_on_campus(candidate)->>'on_campus'), 'null'), ', ')
      from unnest(array['true', '1', 'on-campus', 'PASS', '10.20.0.0/16',
                        '10.20.5.9 OR 1=1', '', ' ', 'localhost', '999.999.999.999']) as candidate
  );
  verdict := case when actual = 'false, false, false, false, false, false, false, false, false, false'
             then 'PASS' else 'FAIL' end;
  return next;

  -- ===== Switching a range off takes effect immediately ==================
  perform public.ivb_set_network_active(v_admin, v_net, false);
  v_res := public.ivb_ip_on_campus('10.20.5.9');
  name := 'deactivating the range stops matching on the very next check';
  expected := 'on_campus=false';
  actual := 'on_campus=' || (v_res->>'on_campus');
  verdict := case when not (v_res->>'on_campus')::boolean then 'PASS' else 'FAIL' end;
  return next;

  perform public.ivb_set_network_active(v_admin, v_net, true);

  -- ===== A grant opens the door, a revoke closes it ======================
  perform public.ivb_set_capability(v_admin, v_teacher, 'MANAGE_NETWORKS', true);
  name := 'granting MANAGE_NETWORKS admits the teacher on the very next call';
  expected := 'true';
  actual := public.ivb_may_manage_networks(v_teacher)::text;
  verdict := case when public.ivb_may_manage_networks(v_teacher) then 'PASS' else 'FAIL' end;
  return next;

  perform public.ivb_set_capability(v_admin, v_teacher, 'MANAGE_NETWORKS', false);
  v_res := public.ivb_list_networks(v_teacher);
  name := 'revoking it refuses them on the very next call — no re-login';
  expected := 'ok=false, FORBIDDEN';
  actual := 'ok=' || (v_res->>'ok') || ', ' || coalesce(v_res->>'error', 'none');
  verdict := case when not (v_res->>'ok')::boolean and v_res->>'error' = 'FORBIDDEN'
             then 'PASS' else 'FAIL' end;
  return next;

  -- ===== Clean up and restore ===========================================
  delete from public.audit_logs where entity_id = v_net or actor_id in (v_admin, v_teacher);
  delete from public.allowed_networks where id = v_net;
  delete from public.capability_grants where faculty_id = v_teacher;
  delete from public.faculty where id in (v_admin, v_teacher);
  update public.allowed_networks set is_active = true where id = any (v_saved);
end;
$$;

comment on function public.ivb_test_network_verification() is
  'The Phase 6 gate. Restores any genuinely-configured ranges before returning.';

revoke execute on function public.ivb_test_network_verification() from public, anon, authenticated;
grant execute on function public.ivb_test_network_verification() to service_role;;
