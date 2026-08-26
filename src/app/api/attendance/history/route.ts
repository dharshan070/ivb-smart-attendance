import { requireStudent } from "@/lib/auth/context";
import { json, route } from "@/lib/http";
import { serviceClient } from "@/lib/supabase/service";
import { rpc } from "@/lib/supabase/rpc";

export const dynamic = "force-dynamic";

/**
 * Past lectures with verified time, percentage and result.
 *
 * Scoped by the student id the SERVER resolved from the session cookie. There is no
 * student_id parameter on this route — not an optional one, not an ignored one — so there
 * is nothing to tamper with in order to read somebody else's record.
 */
export const GET = route(async () => {
  const student = await requireStudent();

  const history = await rpc(serviceClient(), "ivb_student_history", {
    p_student_id: student.studentId,
  });

  return json({ history });
});
