import { z } from "zod";

import { requireAdmin } from "@/lib/auth/context";
import { fail, json, readBody, route } from "@/lib/http";
import { serviceClient } from "@/lib/supabase/service";
import { rpc } from "@/lib/supabase/rpc";

export const dynamic = "force-dynamic";

const StaffBody = z.object({
  id: z.string().uuid().nullable().optional(),
  full_name: z.string().trim().min(1).max(200),
  email: z.string().trim().email().max(320),
  staff_code: z.string().trim().max(50).nullable().optional(),
  department: z.string().trim().max(120).nullable().optional(),
  base_role: z.enum(["faculty", "admin"]),
  status: z.enum(["active", "inactive"]),
});

/**
 * Staff accounts.
 *
 * Base-role admin only — MANAGE_FACULTY is non-grantable precisely because whoever can edit
 * staff accounts can create an administrator. The guard is repeated inside the SQL function,
 * along with the two refusals that stop the college locking itself out: you cannot demote or
 * deactivate the last active admin, and you cannot demote yourself.
 */
export const GET = route(async () => {
  const admin = await requireAdmin();

  const result = await rpc(serviceClient(), "ivb_list_staff", { p_actor_id: admin.facultyId });
  if (!result.ok) return fail(403, result.error ?? "FORBIDDEN", result.message ?? "Not available.");

  return json(result);
});

export const POST = route(async (request: Request) => {
  const admin = await requireAdmin();
  const body = await readBody(request, StaffBody);

  const result = await rpc(serviceClient(), "ivb_upsert_staff", {
    p_actor_id: admin.facultyId,
    p_faculty_id: body.id ?? null,
    p_full_name: body.full_name,
    p_email: body.email,
    p_staff_code: body.staff_code ?? null,
    p_department: body.department ?? null,
    p_base_role: body.base_role,
    p_status: body.status,
  });

  if (!result.ok) {
    return fail(
      result.error === "FORBIDDEN" ? 403 : 400,
      result.error ?? "REFUSED",
      result.message ?? "That could not be saved.",
    );
  }

  return json({ status: "OK" as const, id: result.id });
});
