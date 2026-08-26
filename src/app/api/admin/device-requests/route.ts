import { requireCapability } from "@/lib/auth/context";
import { CAPABILITIES } from "@/lib/auth/capabilities";
import { fail, json, route } from "@/lib/http";
import { serviceClient } from "@/lib/supabase/service";
import { rpc } from "@/lib/supabase/rpc";

export const dynamic = "force-dynamic";

/**
 * The device change queue.
 *
 * Gated on APPROVE_DEVICE_REBIND, re-resolved on this request — and checked again inside
 * ivb_list_rebind_requests, which refuses an actor who does not hold it regardless of what
 * reached it. The capability is deliberately separate from Manage students: approving a
 * rebind moves an account onto someone else's hardware, which is an impersonation lever in
 * the same class as resetting a PIN.
 */
export const GET = route(async (request: Request) => {
  const staff = await requireCapability(CAPABILITIES.APPROVE_DEVICE_REBIND);

  // Decided requests are history, not work. They are off by default so the queue shows
  // what still needs a person, and available so "who approved that, and when" is
  // answerable without opening the audit log.
  const includeDecided = new URL(request.url).searchParams.get("include_decided") === "1";

  const result = await rpc(serviceClient(), "ivb_list_rebind_requests", {
    p_actor_id: staff.facultyId,
    p_include_decided: includeDecided,
  });

  if (!result.ok) return fail(403, result.error ?? "FORBIDDEN", result.message ?? "Not available.");

  return json({ status: "OK" as const, requests: result.requests ?? [] });
});
