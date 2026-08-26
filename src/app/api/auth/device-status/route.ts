import { cookies } from "next/headers";

import { DEVICE_NOTICE_COOKIE, parseDeviceNotice } from "@/lib/auth/device-notice";
import { json, route } from "@/lib/http";
import { serviceClient } from "@/lib/supabase/service";

export const dynamic = "force-dynamic";

/**
 * "Has staff approved my device yet?" — the only question this endpoint answers.
 *
 * Reachable without a session, because a student blocked at the door does not have one.
 * What keeps that safe is that the caller cannot ask about an arbitrary request: the id
 * comes from an httpOnly cookie this server set after the student proved their PIN, never
 * from the query string or the body. Someone who forges the cookie has to guess a v4 uuid.
 *
 * WHAT IT DELIBERATELY DOES NOT RETURN: the device fingerprint (it is a hashed secret, and
 * echoing it would hand an attacker the exact value to replay), the requested user-agent,
 * the student id, the re-login policy in force, or who decided. A student needs to know
 * whether to keep waiting. None of the rest helps them, and all of it helps someone else.
 */
export const GET = route(async () => {
  const store = await cookies();
  const notice = parseDeviceNotice(store.get(DEVICE_NOTICE_COOKIE)?.value);

  if (!notice) return json({ state: "NONE" as const });
  if (notice.state === "UNIDENTIFIED") return json({ state: "UNIDENTIFIED" as const });

  const { data } = await serviceClient()
    .from("device_rebind_requests")
    .select("status, kind, requested_at, decided_at")
    .eq("id", notice.requestId)
    .maybeSingle();

  // The row can legitimately be gone: staff cancelled it, or the student was approved and
  // a later block opened a fresh one. "We are not tracking anything for you" is the honest
  // answer, and it is the same answer a forged cookie gets.
  if (!data) return json({ state: "NOT_BOUND" as const, request: null });

  return json({
    state: "NOT_BOUND" as const,
    request: {
      status: data.status,
      kind: data.kind,
      requested_at: data.requested_at,
      decided_at: data.decided_at,
    },
  });
});
