import { z } from "zod";

import { requireCapability } from "@/lib/auth/context";
import { CAPABILITIES } from "@/lib/auth/capabilities";
import { fail, json, readBody, route } from "@/lib/http";
import { serviceClient } from "@/lib/supabase/service";
import { rpc } from "@/lib/supabase/rpc";

export const dynamic = "force-dynamic";

const CreateNetworkBody = z.object({
  label: z.string().trim().min(1).max(120),
  cidr: z.string().trim().min(1).max(64),
});

/**
 * The campus network allowlist.
 *
 * Gated on MANAGE_NETWORKS, which is re-resolved on every request — and checked again
 * inside the SQL functions, which are the only things permitted to write the table.
 */
export const GET = route(async () => {
  const staff = await requireCapability(CAPABILITIES.MANAGE_NETWORKS);

  const result = await rpc(serviceClient(), "ivb_list_networks", { p_actor_id: staff.facultyId });
  if (!result.ok) return fail(403, result.error ?? "FORBIDDEN", result.message ?? "Not available.");

  return json(result);
});

export const POST = route(async (request: Request) => {
  const staff = await requireCapability(CAPABILITIES.MANAGE_NETWORKS);
  const body = await readBody(request, CreateNetworkBody);

  const result = await rpc(serviceClient(), "ivb_create_network", {
    p_actor_id: staff.facultyId,
    p_label: body.label,
    p_cidr: body.cidr,
  });

  if (!result.ok) {
    return fail(
      result.error === "FORBIDDEN" ? 403 : 400,
      result.error ?? "REFUSED",
      result.message ?? "That range was refused.",
    );
  }

  return json({ status: "OK" as const, id: result.id }, { status: 201 });
});
