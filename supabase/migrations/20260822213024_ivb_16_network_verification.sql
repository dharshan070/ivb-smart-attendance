-- IVB Smart Attendance — Migration 16
-- Phase 6: network verification.
--
-- WHAT THIS PROVES, AND WHAT IT DOES NOT
-- --------------------------------------
-- A browser CANNOT read the Wi-Fi SSID. Nothing here, in the routes above it, or in any UI
-- copy may imply otherwise. What this checks is that the REQUEST arrived from an address
-- inside a campus CIDR — and since every student on campus shares one public IP, that
-- proves the NETWORK, not the person. It is a coarse, necessary-but-not-sufficient gate.
-- Establishing that the person accruing time is the registered student is the FACE
-- module's job, in Phase 7.
--
-- The address is read from the trusted proxy header on the SERVER and passed in here. It
-- is never taken from a request body, and there is no argument to any of these functions
-- that a client could set to force a pass.

-- ---------------------------------------------------------------------------
-- ivb_normalise_ip — turn whatever the proxy header held into an inet, or NULL.
-- ---------------------------------------------------------------------------
create or replace function public.ivb_normalise_ip(p_ip text)
returns inet
language plpgsql
immutable
set search_path = ''
as $$
declare
  v      text := btrim(coalesce(p_ip, ''));
  v_last text;
begin
  if v = '' then
    return null;
  end if;

  -- "[2001:db8::1]:443" -> "2001:db8::1"
  if v like '[%]%' then
    v := substring(v from 2 for position(']' in v) - 2);
  -- "203.0.113.7:54321" -> "203.0.113.7". Only when there is exactly one colon, so a bare
  -- IPv6 address is left alone.
  elsif v like '%:%' and length(v) - length(replace(v, ':', '')) = 1 then
    v := split_part(v, ':', 1);
  end if;

  -- Drop a zone identifier: "fe80::1%eth0"
  v := split_part(v, '%', 1);

  -- IPv4-mapped IPv6 ("::ffff:203.0.113.7") is what many proxies emit for an IPv4 client.
  -- Postgres treats it as IPv6, so a v4 CIDR would never match it. Unwrap it.
  if lower(v) like '::ffff:%' then
    v_last := split_part(v, ':', array_length(string_to_array(v, ':'), 1));
    if v_last ~ '^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$' then
      v := v_last;
    end if;
  end if;

  return v::inet;
exception
  -- Anything unparseable resolves to NULL, and NULL is never on campus. Fail closed.
  when others then
    return null;
end;
$$;

comment on function public.ivb_normalise_ip(text) is
  'Parses a proxy-header address into an inet, unwrapping IPv4-mapped IPv6 so a v4 CIDR can
   match it. Returns NULL for anything unparseable — and NULL never matches a network.';

-- ---------------------------------------------------------------------------
-- ivb_ip_on_campus — the check itself.
--
-- Deliberately does NOT return the address. The server already has it; echoing it back
-- would put a student's IP one careless spread operator away from the browser.
-- ---------------------------------------------------------------------------
create or replace function public.ivb_ip_on_campus(p_ip text)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  v_ip         inet := public.ivb_normalise_ip(p_ip);
  v_configured boolean;
  v_label      text;
begin
  select exists (select 1 from public.allowed_networks where is_active) into v_configured;

  -- No active CIDR configured. This is NOT a pass: a lecture that asks for network
  -- verification against an empty allowlist is misconfigured, and answering "fine" would
  -- be exactly the synthetic pass the rules forbid. The reason is specific so that whoever
  -- sees it knows to go and add the college's range.
  if not v_configured then
    return jsonb_build_object('configured', false, 'on_campus', false, 'matched', null);
  end if;

  if v_ip is null then
    return jsonb_build_object('configured', true, 'on_campus', false, 'matched', null);
  end if;

  -- Most specific match wins, so a narrow lab range can be labelled distinctly from the
  -- wide campus range that contains it.
  select an.label into v_label
    from public.allowed_networks an
   where an.is_active
     and v_ip <<= an.cidr
   order by masklen(an.cidr) desc
   limit 1;

  return jsonb_build_object('configured', true, 'on_campus', v_label is not null, 'matched', v_label);
end;
$$;

-- ---------------------------------------------------------------------------
-- Managing the allowlist. Gated on MANAGE_NETWORKS, resolved on every call.
-- ---------------------------------------------------------------------------
create or replace function public.ivb_may_manage_networks(p_actor_id uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select 1 from public.faculty f
     where f.id = p_actor_id
       and f.status = 'active'
       and (f.base_role = 'admin'
            or 'MANAGE_NETWORKS' = any (public.resolve_capabilities(p_actor_id)))
  );
$$;

create or replace function public.ivb_create_network(p_actor_id uuid, p_label text, p_cidr text)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_cidr cidr;
  v_id   uuid;
begin
  if not public.ivb_may_manage_networks(p_actor_id) then
    return jsonb_build_object('ok', false, 'error', 'FORBIDDEN',
      'message', 'You do not have access to campus network settings.');
  end if;

  if btrim(coalesce(p_label, '')) = '' then
    return jsonb_build_object('ok', false, 'error', 'BAD_LABEL',
      'message', 'Give the range a name, so the next administrator knows what it is.');
  end if;

  begin
    v_cidr := p_cidr::cidr;
  exception when others then
    return jsonb_build_object('ok', false, 'error', 'BAD_CIDR',
      'message', 'That is not a valid network range. Use something like 10.20.0.0/16.');
  end;

  -- A range that covers the whole internet is not an allowlist, it is an off switch that
  -- looks like a control. Refuse it rather than let someone disable the check by accident.
  if masklen(v_cidr) = 0 then
    return jsonb_build_object('ok', false, 'error', 'TOO_BROAD',
      'message', 'That range covers every address on the internet, which would verify nothing. '
                 'If you want to turn the check off, switch it off on the lecture instead.');
  end if;

  insert into public.allowed_networks (label, cidr, created_by)
  values (btrim(p_label), v_cidr, p_actor_id)
  returning id into v_id;

  insert into public.audit_logs (actor_type, actor_id, action, entity_type, entity_id, after)
  values ('faculty', p_actor_id, 'NETWORK_ADDED', 'allowed_network', v_id,
          jsonb_build_object('label', btrim(p_label), 'cidr', v_cidr::text));

  return jsonb_build_object('ok', true, 'id', v_id);
end;
$$;

create or replace function public.ivb_set_network_active(p_actor_id uuid, p_id uuid, p_active boolean)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  n record;
begin
  if not public.ivb_may_manage_networks(p_actor_id) then
    return jsonb_build_object('ok', false, 'error', 'FORBIDDEN',
      'message', 'You do not have access to campus network settings.');
  end if;

  select * into n from public.allowed_networks where id = p_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'NOT_FOUND', 'message', 'No such network range.');
  end if;

  update public.allowed_networks set is_active = p_active where id = p_id;

  insert into public.audit_logs (actor_type, actor_id, action, entity_type, entity_id, before, after)
  values ('faculty', p_actor_id,
          case when p_active then 'NETWORK_ENABLED' else 'NETWORK_DISABLED' end,
          'allowed_network', p_id,
          jsonb_build_object('is_active', n.is_active),
          jsonb_build_object('is_active', p_active));

  return jsonb_build_object('ok', true, 'is_active', p_active);
end;
$$;

create or replace function public.ivb_list_networks(p_actor_id uuid)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
begin
  if not public.ivb_may_manage_networks(p_actor_id) then
    return jsonb_build_object('ok', false, 'error', 'FORBIDDEN',
      'message', 'You do not have access to campus network settings.');
  end if;

  return jsonb_build_object(
    'ok', true,
    'any_active', exists (select 1 from public.allowed_networks where is_active),
    'networks', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id',         an.id,
               'label',      an.label,
               'cidr',       an.cidr::text,
               'is_active',  an.is_active,
               'created_at', an.created_at,
               'created_by', f.full_name
             ) order by an.is_active desc, an.label)
        from public.allowed_networks an
        left join public.faculty f on f.id = an.created_by
    ), '[]'::jsonb),
    -- How many lectures are relying on this list right now, so switching the last range
    -- off is visibly a decision rather than a shrug.
    'lectures_requiring', (
      select count(*) from public.guest_lectures
       where require_network_verification and status in ('SCHEDULED', 'ACTIVE', 'LUNCH_BREAK')
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------
revoke execute on function public.ivb_normalise_ip(text) from public, anon, authenticated;
revoke execute on function public.ivb_ip_on_campus(text) from public, anon, authenticated;
revoke execute on function public.ivb_may_manage_networks(uuid) from public, anon, authenticated;
revoke execute on function public.ivb_create_network(uuid, text, text) from public, anon, authenticated;
revoke execute on function public.ivb_set_network_active(uuid, uuid, boolean) from public, anon, authenticated;
revoke execute on function public.ivb_list_networks(uuid) from public, anon, authenticated;

grant execute on function public.ivb_normalise_ip(text) to service_role;
grant execute on function public.ivb_ip_on_campus(text) to service_role;
grant execute on function public.ivb_may_manage_networks(uuid) to service_role;
grant execute on function public.ivb_create_network(uuid, text, text) to service_role;
grant execute on function public.ivb_set_network_active(uuid, uuid, boolean) to service_role;
grant execute on function public.ivb_list_networks(uuid) to service_role;;
