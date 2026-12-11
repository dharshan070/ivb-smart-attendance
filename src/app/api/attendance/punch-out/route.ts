import { z } from "zod";

import { requireStudent } from "@/lib/auth/context";
import { detectTamper, loadLecture, recordTamperAttempt, verifyStudent } from "@/lib/attendance/service";
import { fail, json, route } from "@/lib/http";
import { serviceClient } from "@/lib/supabase/service";
import { rpc } from "@/lib/supabase/rpc";

export const dynamic = "force-dynamic";

const PunchOutBody = z.object({ lecture_id: z.string().uuid() });

/**
 * Leave a lecture.
 *
 * This is the ONE close that happens at now() rather than at last_heartbeat_at: the
 * request itself is the proof that the student was still there a moment ago.
 *
 * When FACE verification is enabled (Phase 7) it runs here too — leaving is one of the
 * three points where identity is re-established. Until then the module returns NOT_ENABLED
 * and nothing pretends otherwise.
 */
export const POST = route(async (request: Request) => {
  const student = await requireStudent();

  const raw: unknown = await request.json().catch(() => ({}));
  const body = PunchOutBody.parse(raw);

  const lecture = await loadLecture(body.lecture_id);
  if (!lecture) {
    return fail(404, "NO_SUCH_LECTURE", "That lecture does not exist.");
  }
  if (lecture.attendance_source === "NETWORK") {
    return fail(409, "NETWORK_SOURCE_AUTHORITATIVE", "Attendance pauses automatically when verified network presence leaves the approved zone.");
  }

  // Punch-out is the one close that happens at now() rather than at the last confirmed
  // heartbeat — so it credits the seconds since that beat, and it is one of the three
  // points where identity is re-established.
  const { outcome } = await verifyStudent(student, lecture, "PUNCH_OUT");

  if (!outcome.passed) {
    // Refusing costs the student almost nothing and it is the honest outcome: the session
    // simply closes on its own at their last confirmed heartbeat, which is at most one
    // grace window ago. Say that, so nobody thinks their afternoon just evaporated.
    // The reason travels, same as at punch-in, so the screen can offer the camera instead
    // of leaving a student staring at a Leave button that keeps refusing.
    return json(
      {
        error: "VERIFICATION_FAILED",
        message:
          "We could not confirm it is you, so this session was not closed here. " +
          "Your earned time is safe — it will close automatically at your last confirmed check-in.",
        reason: outcome.reason,
        verification: outcome.results,
      },
      { status: 403 },
    );
  }

  const result = await rpc(serviceClient(), "ivb_punch_out", {
    p_student_id: student.studentId,
    p_lecture_id: body.lecture_id,
  });

  await recordTamperAttempt(result.payload?.attendance_session_id ?? null, detectTamper(raw));

  if (!result.ok) {
    return fail(409, result.error ?? "REFUSED", result.message ?? "Could not close that session.");
  }

  return json(result.payload);
});
