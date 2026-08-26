import { requireStudent } from "@/lib/auth/context";
import { json, route } from "@/lib/http";
import { serviceClient } from "@/lib/supabase/service";
import { rpc } from "@/lib/supabase/rpc";

export const dynamic = "force-dynamic";

/**
 * The lecture this student can join right now.
 *
 * Everything — which lecture is live, the countable total, the time required — is decided
 * inside ivb_active_lecture(), against Postgres's clock and via countable_seconds(). This
 * route resolves who is asking and passes the answer through. It computes nothing, because
 * a second copy of the attendance math up here would be free to drift from the first.
 */
export const GET = route(async () => {
  const student = await requireStudent();

  const result = await rpc(serviceClient(), "ivb_active_lecture", {
    p_student_id: student.studentId,
  });

  return json(result);
});
