import { requireCapability } from "@/lib/auth/context";
import { CAPABILITIES } from "@/lib/auth/capabilities";
import { clientIp } from "@/lib/auth/session";
import { json, route } from "@/lib/http";
import { serviceClient } from "@/lib/supabase/service";
import { rpc } from "@/lib/supabase/rpc";

export const dynamic = "force-dynamic";

/**
 * "What address does the server see me coming from, and does it count as campus?"
 *
 * Setting up a campus allowlist is otherwise guesswork: an administrator has to know the
 * college's PUBLIC address, which is not the address any device shows them, and then hope
 * they got the range right. This answers both halves directly — sitting on the network you
 * want to allow, you can read the exact value to enter and immediately confirm it matches.
 *
 * WHY IT IS SAFE TO RETURN AN IP HERE, when nothing else in this system does: the only
 * address it will ever reveal is the caller's own, to a caller who already holds
 * MANAGE_NETWORKS. It cannot be asked about anybody else.
 */
export const GET = route(async () => {
  await requireCapability(CAPABILITIES.MANAGE_NETWORKS);

  // Read from the trusted proxy header on the SERVER — the same source the verification
  // chain uses, so what this reports is exactly what a heartbeat would be judged on.
  const ip = await clientIp();

  const result = ip
    ? await rpc(serviceClient(), "ivb_ip_on_campus", { p_ip: ip })
    : { configured: false, on_campus: false, matched: null };

  return json({
    /** Exactly as the server received it, before any normalisation. */
    your_address: ip,
    /** Is any range switched on at all? */
    configured: result.configured,
    /** Would a heartbeat from here pass the campus check right now? */
    on_campus: result.on_campus,
    /** Which range matched, if any. */
    matched: result.matched,
    /**
     * A ready-to-paste single-address range. Correct for a fixed office line; for anything
     * on home broadband the address is usually dynamic and this will go stale.
     */
    suggested_cidr: ip ? (ip.includes(":") ? `${ip}/128` : `${ip}/32`) : null,
  });
});
