import { requireStaff } from "@/lib/auth/context";
import { fail, json, route } from "@/lib/http";
import { serviceClient } from "@/lib/supabase/service";
import { rpc } from "@/lib/supabase/rpc";

export const dynamic = "force-dynamic";

/**
 * The live register.
 *
 * Every figure here is the same one the student sees, from the same function — so a
 * teacher watching 62% at 14:00 and the student watching 62% at 14:00 are reading one
 * number, not two that happen to agree.
 *
 * `heartbeat_age_seconds` is the honest staleness signal: a row whose age exceeds the
 * grace window is a student the server has stopped hearing from, and their time stopped
 * accruing at their last confirmed beat — not now.
 */
export const GET = route(async (_request: Request, context: RouteContext<"/api/faculty/lectures/[id]/live">) => {
  const staff = await requireStaff();
  const { id } = await context.params;

  const result = await rpc(serviceClient(), "ivb_lecture_register", {
    p_actor_id: staff.facultyId,
    p_lecture_id: id,
  });

  if (!result.ok) {
    return fail(
      result.error === "FORBIDDEN" ? 403 : 404,
      result.error ?? "NOT_FOUND",
      result.message ?? "No such lecture.",
    );
  }

  return json(result);
});
