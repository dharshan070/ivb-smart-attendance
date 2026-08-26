import { z } from "zod";

import { requireStudent } from "@/lib/auth/context";
import { detectTamper, loadLecture, recordTamperAttempt, verifyStudent, HEARTBEAT_PERIOD_SECONDS } from "@/lib/attendance/service";
import { keyedHash } from "@/lib/crypto";
import { fail, json, route } from "@/lib/http";
import { serviceClient } from "@/lib/supabase/service";
import { rpc } from "@/lib/supabase/rpc";

export const dynamic = "force-dynamic";

const PunchInBody = z.object({
  lecture_id: z.string().uuid(),
  device_fingerprint: z.string().max(200).optional(),
});

/**
 * Join a lecture.
 *
 * Punching in does NOT make a student present. It opens the first verified interval; only
 * crossing the threshold makes anyone present, and that is decided by the engine from the
 * intervals, never here.
 */
export const POST = route(async (request: Request) => {
  const student = await requireStudent();

  const raw: unknown = await request.json().catch(() => ({}));
  const body = PunchInBody.parse(raw);

  const lecture = await loadLecture(body.lecture_id);
  if (!lecture) {
    return fail(404, "NO_SUCH_LECTURE", "That lecture does not exist.");
  }

  const { outcome, ipHash } = await verifyStudent(student, lecture, "PUNCH_IN");

  if (!outcome.passed) {
    return fail(
      403,
      "VERIFICATION_FAILED",
      "You cannot join this lecture yet — verification did not pass.",
    );
  }

  const result = await rpc(serviceClient(), "ivb_punch_in", {
    p_student_id: student.studentId,
    p_lecture_id: body.lecture_id,
    p_verification_method: outcome.methodLabel,
    p_client_ip_hash: ipHash,
    p_device_fingerprint_hash: body.device_fingerprint ? keyedHash(body.device_fingerprint) : null,
  });

  await recordTamperAttempt(result.payload?.attendance_session_id ?? null, detectTamper(raw));

  if (!result.ok) {
    // A second punch-in is a 409 Conflict, and there is still exactly one attendance
    // session and one open interval — the partial unique index guarantees that even if two
    // requests arrive at the same instant.
    const status = result.error === "ALREADY_OPEN" ? 409 : 400;
    return json(
      { error: result.error, message: result.message, ...(result.payload ?? {}) },
      { status },
    );
  }

  return json({
    ...result.payload,
    verification: outcome.results,
    heartbeat_period_seconds: HEARTBEAT_PERIOD_SECONDS,
  });
});
