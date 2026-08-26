import { requireStaff } from "@/lib/auth/context";
import { fail, json, route } from "@/lib/http";
import { serviceClient } from "@/lib/supabase/service";
import { rpc } from "@/lib/supabase/rpc";

export const dynamic = "force-dynamic";

/**
 * Stop a lecture early.
 *
 * This sets `stopped_at`, which moves `effective_end` — and the denominator shrinks with
 * it. A student who was present for all four hours of a lecture cut short at 15:00 reads
 * 100%, not 57%. Without that rule nobody could ever pass a shortened lecture.
 *
 * It is also the point of no return: every attendance_session for the lecture is finalised
 * in the same transaction, and finalised records are corrected by appending, never by
 * editing.
 */
export const POST = route(async (_request: Request, context: RouteContext<"/api/faculty/lectures/[id]/stop">) => {
  const staff = await requireStaff();
  const { id } = await context.params;

  const result = await rpc(serviceClient(), "ivb_stop_lecture", {
    p_actor_id: staff.facultyId,
    p_lecture_id: id,
  });

  if (!result.ok) {
    return fail(
      result.error === "FORBIDDEN" ? 403 : 409,
      result.error ?? "REFUSED",
      result.message ?? "Could not stop that lecture.",
    );
  }

  return json({
    status: "OK" as const,
    stopped_at: result.stopped_at,
    sessions_finalised: result.sessions_finalised,
  });
});
