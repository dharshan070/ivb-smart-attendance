import { requireCapability } from "@/lib/auth/context";
import { CAPABILITIES } from "@/lib/auth/capabilities";
import { validatePin } from "@/lib/auth/policy";
import { hashSecret, newNumericPin } from "@/lib/crypto";
import { fail, json, route } from "@/lib/http";
import { serviceClient } from "@/lib/supabase/service";
import { rpc } from "@/lib/supabase/rpc";

export const dynamic = "force-dynamic";

/**
 * Issue a student a new PIN.
 *
 * The PIN is GENERATED here and shown to the staff member exactly once, in the response, to
 * read out to the student. It is hashed before it touches the database and it is not
 * written to the audit log — the log records that a reset happened and who did it, which is
 * the question that gets asked later, not what the secret was.
 *
 * This is deliberately its own capability. Whoever can reset a PIN can sign in as that
 * student and earn their attendance, which is a different and larger power than editing
 * their class or their surname.
 */
export const POST = route(async (_request: Request, context: RouteContext<"/api/admin/students/[id]/reset-pin">) => {
  const staff = await requireCapability(CAPABILITIES.RESET_STUDENT_PIN);
  const { id } = await context.params;

  const client = serviceClient();

  const { data: student } = await client
    .from("students")
    .select("roll_number, full_name")
    .eq("id", id)
    .maybeSingle();

  if (!student) return fail(404, "NOT_FOUND", "No such student.");

  // Generated, then held to the same rules a student would be. A randomly issued PIN can
  // still come out as 1234 or as four digits sitting inside their own roll number.
  let pin = "";
  for (let attempt = 0; attempt < 25; attempt += 1) {
    const candidate = newNumericPin(6);
    if (validatePin(candidate, student.roll_number).ok) {
      pin = candidate;
      break;
    }
  }

  if (pin === "") {
    return fail(500, "INTERNAL_ERROR", "Could not generate a PIN. Try again.");
  }

  const result = await rpc(client, "ivb_reset_student_pin", {
    p_actor_id: staff.facultyId,
    p_student_id: id,
    p_pin_hash: await hashSecret(pin),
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
    roll_number: student.roll_number,
    full_name: student.full_name,
    // Shown once. Not stored anywhere in plaintext, including the audit log.
    pin,
  });
});
