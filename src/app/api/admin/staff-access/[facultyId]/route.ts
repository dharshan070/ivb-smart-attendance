import { z } from "zod";

import { requireAdmin } from "@/lib/auth/context";
import { fail, json, readBody, route } from "@/lib/http";
import { serviceClient } from "@/lib/supabase/service";
import { rpc } from "@/lib/supabase/rpc";

export const dynamic = "force-dynamic";

const ToggleBody = z.object({
  capability_code: z.string().min(1).max(64),
  enabled: z.boolean(),
});

/**
 * Flip one capability on or off for one teacher.
 *
 * Every guard — actor is an active base-role admin, target is faculty and not an admin,
 * the capability exists and is grantable, no self-grant — is enforced inside
 * ivb_set_capability(), in the database, in the same transaction as the audit row.
 *
 * That placement is the point. A guard written here could be bypassed by any future route
 * that forgets it. A guard in the function cannot be bypassed by anything that calls the
 * function, and nothing else is permitted to write capability_grants.
 */
export const POST = route(async (request: Request, context: RouteContext<"/api/admin/staff-access/[facultyId]">) => {
  const admin = await requireAdmin();
  const { facultyId } = await context.params;
  const body = await readBody(request, ToggleBody);

  const result = await rpc(serviceClient(), "ivb_set_capability", {
    p_actor_id: admin.facultyId,
    p_faculty_id: facultyId,
    p_capability_code: body.capability_code,
    p_enabled: body.enabled,
  });

  if (!result.ok) {
    const status = result.error === "NOT_GRANTABLE" || result.error === "FORBIDDEN" ? 403 : 400;
    return fail(status, result.error ?? "REFUSED", result.message ?? "That change was refused.");
  }

  // The teacher sees the effect on their very next request: capabilities are resolved from
  // the database each time, never cached in their cookie and never in their session row.
  return json({
    status: "OK" as const,
    capability_code: body.capability_code,
    enabled: result.enabled ?? body.enabled,
    changed: result.changed ?? false,
  });
});
