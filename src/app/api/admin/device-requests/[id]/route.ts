import { z } from "zod";

import { requireCapability } from "@/lib/auth/context";
import { CAPABILITIES } from "@/lib/auth/capabilities";
import { fail, json, readBody, route } from "@/lib/http";
import { serviceClient } from "@/lib/supabase/service";
import { rpc } from "@/lib/supabase/rpc";

export const dynamic = "force-dynamic";

const DecideBody = z.object({
  approve: z.boolean(),
  /** Free text for the register: "student showed ID card", "phone reported stolen". */
  note: z.string().trim().max(400).optional(),
});

/**
 * Approve or deny one request.
 *
 * Everything that matters happens inside ivb_decide_rebind, in one transaction: the old
 * device is RETIRED rather than deleted so "which device was this attendance taken on"
 * stays answerable, the new one is bound, every existing session for that student is
 * revoked, and an audit row is written. A decided request is never edited — deciding one
 * twice is refused, and a re-request is a new row.
 *
 * There is no DELETE here, for the same reason there is none on the network allowlist: a
 * request that explains why a student's attendance came from a different phone is part of
 * that explanation.
 */
export const POST = route(async (request: Request, context: RouteContext<"/api/admin/device-requests/[id]">) => {
  const staff = await requireCapability(CAPABILITIES.APPROVE_DEVICE_REBIND);
  const { id } = await context.params;
  const body = await readBody(request, DecideBody);

  const result = await rpc(serviceClient(), "ivb_decide_rebind", {
    p_actor_id: staff.facultyId,
    p_request_id: id,
    p_approve: body.approve,
    p_note: body.note ?? null,
  });

  if (!result.ok) {
    const status = result.error === "FORBIDDEN" ? 403 : result.error === "NOT_FOUND" ? 404 : 409;
    return fail(status, result.error ?? "REFUSED", result.message ?? "That decision was refused.");
  }

  return json({
    status: "OK" as const,
    approved: result.approved ?? body.approve,
    // Shown to staff so they can tell the student "you will need to sign in again".
    sessions_revoked: result.sessions_revoked ?? 0,
  });
});
