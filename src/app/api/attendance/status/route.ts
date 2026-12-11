import { requireStudent } from "@/lib/auth/context";
import { loadLecture, verifyStudent, HEARTBEAT_PERIOD_SECONDS } from "@/lib/attendance/service";
import { fail, json, route } from "@/lib/http";
import { serviceClient } from "@/lib/supabase/service";
import { rpc } from "@/lib/supabase/rpc";

export const dynamic = "force-dynamic";

/**
 * The same authoritative payload as the heartbeat, without opening, closing or extending
 * anything.
 *
 * Used on page load and on reconnect. Calling it can never change what a student earned,
 * which is what makes it safe to call from a refresh loop or a flaky connection.
 */
export const GET = route(async (request: Request) => {
  const student = await requireStudent();

  const lectureId = new URL(request.url).searchParams.get("lecture_id");
  if (!lectureId) {
    return fail(400, "BAD_REQUEST", "A lecture_id is required.");
  }

  const lecture = await loadLecture(lectureId);
  if (!lecture) {
    return fail(404, "NO_SUCH_LECTURE", "That lecture does not exist.");
  }

  const result = await rpc(serviceClient(), "ivb_attendance_status", {
    p_student_id: student.studentId,
    p_lecture_id: lectureId,
  });

  if (!result.ok) {
    if (lecture.attendance_source === "NETWORK") {
      return json({ attendance_source: "NETWORK", network_presence: "WAITING", server_time: new Date().toISOString() });
    }
    return fail(404, result.error ?? "NOT_STARTED", result.message ?? "No attendance record yet.");
  }

  // Reported so the UI can show the live chain state, but this endpoint never acts on the
  // verdict — that is the heartbeat's job.
  if (lecture.attendance_source === "NETWORK") {
    return json({ ...result.payload, attendance_source: "NETWORK", heartbeat_period_seconds: HEARTBEAT_PERIOD_SECONDS });
  }
  const { outcome } = await verifyStudent(student, lecture);

  return json({
    ...result.payload,
    attendance_source: lecture.attendance_source,
    verification: outcome.results,
    heartbeat_period_seconds: HEARTBEAT_PERIOD_SECONDS,
  });
});
