-- IVB Smart Attendance — Migration 18
-- SECURITY FIX found by ivb_test_network_verification().
--
-- THE HOLE: Postgres `inet` happily accepts a netmask, so '10.20.0.0/16'::inet is valid and
-- '10.20.0.0/16'::inet <<= '10.20.0.0/16'::cidr is TRUE. Anyone able to influence the
-- address string — a forged X-Forwarded-For in a deployment where no proxy overwrites it —
-- could pass the whole campus range instead of an address and be judged on campus.
--
-- THE FIX: a client address is a single host, always. Reject any input carrying a netmask,
-- and require the parsed value to be a full-width host (/32 for IPv4, /128 for IPv6).
-- Now the worst a forged header can do is name a different single address, which is the
-- inherent limit of any IP-based check and precisely why this one is documented as a
-- coarse gate rather than proof of presence.

create or replace function public.ivb_normalise_ip(p_ip text)
returns inet
language plpgsql
immutable
set search_path = ''
as $$
declare
  v      text := btrim(coalesce(p_ip, ''));
  v_last text;
  v_out  inet;
begin
  if v = '' then
    return null;
  end if;

  -- A real client address never carries a netmask. Refuse it outright rather than trying
  -- to strip it: "10.20.0.0/16" is an attempt to be judged as a whole range, not a typo.
  if position('/' in v) > 0 then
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

  v_out := v::inet;

  -- Belt and braces: whatever route it took through the branches above, the result must be
  -- a single host.
  if family(v_out) = 4 and masklen(v_out) <> 32 then
    return null;
  end if;
  if family(v_out) = 6 and masklen(v_out) <> 128 then
    return null;
  end if;

  return v_out;
exception
  -- Anything unparseable resolves to NULL, and NULL is never on campus. Fail closed.
  when others then
    return null;
end;
$$;

comment on function public.ivb_normalise_ip(text) is
  'Parses a proxy-header address into a single-host inet, unwrapping IPv4-mapped IPv6 so a
   v4 CIDR can match it. Returns NULL for anything unparseable OR for anything carrying a
   netmask — a range is not an address, and accepting one would let a forged header be
   judged as the whole campus. NULL never matches a network.';;
