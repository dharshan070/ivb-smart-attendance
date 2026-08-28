import { z } from "zod";

import { requireStaff } from "@/lib/auth/context";
import { fail, json, readBody, route } from "@/lib/http";
import { serviceClient } from "@/lib/supabase/service";
import { rpc } from "@/lib/supabase/rpc";

export const dynamic = "force-dynamic";

const OverrideBody = z.object({
  student_id: z.string().uuid(),
  result: z.enum(["PRESENT", "HALF_DAY", "ABSENT"]),
  /**
   * Required, and required by the database too.
   *
   * A mark with no reason is not a record of anything. It is also the first thing anybody
   * asks about when a register is queried months later, and "the system let me leave it
   * blank" is not an answer.
   */
  reason: z.string().trim().min(1).max(400),
});

/**
 * Mark a student by hand, ALONGSIDE what the server measured.
 *
 * WHAT THIS DOES NOT DO: change verified_seconds, the percentage, or the computed result.
 * The measurement stays exactly as measured and the register shows both. That is what keeps
 * "attendance is earned time" true while still letting a faculty member deal with a flat
 * battery, a phone left at home, or a student who was plainly in the room.
 *
 * Ownership is checked inside ivb_override_attendance via ivb_may_manage_lecture, so a
 * teacher cannot mark students in somebody else's lecture — and the check is in the
 * database, not here, where no crafted request can route around it.
 */
export const POST = route(async (request: Request, context: RouteContext<"/api/faculty/lectures/[id]/override">) => {
  const staff = await requireStaff();
  const { id } = await context.params;
  const body = await readBody(request, OverrideBody);

  const result = await rpc(serviceClient(), "ivb_override_attendance", {
    p_actor_id: staff.facultyId,
    p_lecture_id: id,
    p_student_id: body.student_id,
    p_result: body.result,
    p_reason: body.reason,
  });

  if (!result.ok) {
    const status =
      result.error === "FORBIDDEN" ? 403 : result.error === "NO_SUCH_STUDENT" ? 404 : 400;
    return fail(status, result.error ?? "REFUSED", result.message ?? "That mark was refused.");
  }

  return json({ status: "OK" as const, result: result.result });
});

/** The marks that currently stand for this lecture. */
export const GET = route(async (_request: Request, context: RouteContext<"/api/faculty/lectures/[id]/override">) => {
  const staff = await requireStaff();
  const { id } = await context.params;

  const result = await rpc(serviceClient(), "ivb_lecture_overrides", {
    p_actor_id: staff.facultyId,
    p_lecture_id: id,
  });

  if (!result.ok) return fail(403, result.error ?? "FORBIDDEN", "That is not your lecture.");

  return json({ status: "OK" as const, overrides: result.overrides ?? [] });
});
