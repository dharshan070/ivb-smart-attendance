import { z } from "zod";

import { requireAdmin } from "@/lib/auth/context";
import { hashSecret, newTemporaryPassword } from "@/lib/crypto";
import { fail, json, readBody, route } from "@/lib/http";
import { serviceClient } from "@/lib/supabase/service";
import { rpc } from "@/lib/supabase/rpc";

export const dynamic = "force-dynamic";

const ResetBody = z.object({
  /**
   * Also wipe their authenticator enrolment.
   *
   * This is how a locked-out admin gets back in: a SECOND admin clears it, and the reset is
   * written to the audit log. There is deliberately no self-service 2FA bypass anywhere in
   * this system — an account that can reset its own second factor does not have one.
   */
  clear_2fa: z.boolean().optional(),
});

export const POST = route(async (request: Request, context: RouteContext<"/api/admin/staff/[id]/reset-secret">) => {
  const admin = await requireAdmin();
  const { id } = await context.params;
  const body = await readBody(request, ResetBody);

  const client = serviceClient();

  const { data: person } = await client
    .from("faculty")
    .select("full_name, email, base_role")
    .eq("id", id)
    .maybeSingle();

  if (!person) return fail(404, "NOT_FOUND", "No such staff member.");

  // Issued, not chosen, and must_reset forces them to replace it on first sign-in.
  const password = newTemporaryPassword();

  const result = await rpc(client, "ivb_reset_staff_secret", {
    p_actor_id: admin.facultyId,
    p_faculty_id: id,
    p_secret_hash: await hashSecret(password),
    p_clear_2fa: body.clear_2fa ?? false,
  });

  if (!result.ok) {
    return fail(
      result.error === "FORBIDDEN" ? 403 : 400,
      result.error ?? "REFUSED",
      result.message ?? "That reset was refused.",
    );
  }

  return json({
    status: "OK" as const,
    email: person.email,
    full_name: person.full_name,
    // Shown once, to be handed over in person. Never stored in plaintext, including in the
    // audit log — which records that a reset happened, not what it produced.
    temporary_password: password,
    cleared_2fa: body.clear_2fa ?? false,
    // An admin whose 2FA was cleared must enrol again before reaching the dashboard.
    will_require_2fa_enrolment: person.base_role === "admin",
  });
});
