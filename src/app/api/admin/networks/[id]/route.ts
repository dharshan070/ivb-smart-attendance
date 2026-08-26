import { z } from "zod";

import { requireCapability } from "@/lib/auth/context";
import { CAPABILITIES } from "@/lib/auth/capabilities";
import { fail, json, readBody, route } from "@/lib/http";
import { serviceClient } from "@/lib/supabase/service";
import { rpc } from "@/lib/supabase/rpc";

export const dynamic = "force-dynamic";

const ToggleBody = z.object({ is_active: z.boolean() });

/**
 * Switch a range on or off.
 *
 * There is no DELETE here on purpose. A range that was active while attendance was being
 * earned is part of the explanation for that attendance; deleting it would make the audit
 * trail lie by omission. Switching it off stops it mattering and keeps the record.
 */
export const PATCH = route(async (request: Request, context: RouteContext<"/api/admin/networks/[id]">) => {
  const staff = await requireCapability(CAPABILITIES.MANAGE_NETWORKS);
  const { id } = await context.params;
  const body = await readBody(request, ToggleBody);

  const result = await rpc(serviceClient(), "ivb_set_network_active", {
    p_actor_id: staff.facultyId,
    p_id: id,
    p_active: body.is_active,
  });

  if (!result.ok) {
    return fail(
      result.error === "FORBIDDEN" ? 403 : 404,
      result.error ?? "REFUSED",
      result.message ?? "That change was refused.",
    );
  }

  return json({ status: "OK" as const, is_active: result.is_active });
});
