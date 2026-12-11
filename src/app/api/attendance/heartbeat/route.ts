import { z } from "zod";

import { requireStudent } from "@/lib/auth/context";
import {
  detectTamper,
  heartbeatOccasion,
  loadLecture,
  recordTamperAttempt,
  verifyStudent,
  HEARTBEAT_PERIOD_SECONDS,
} from "@/lib/attendance/service";
import { keyedHash } from "@/lib/crypto";
import { fail, json, route } from "@/lib/http";
import { serviceClient } from "@/lib/supabase/service";
import { rpc } from "@/lib/supabase/rpc";

export const dynamic = "force-dynamic";

/**
 * The heartbeat.
 *
 * WHAT THE CLIENT SENDS THAT MATTERS: the lecture id. That is all.
 *
 * It may also send its own clock reading and a device fingerprint. Both go into audit
 * metadata and neither enters a calculation — a phone five hours out of sync earns exactly
 * what a correct one earns. There is no field in this schema, and none accepted outside
 * it, that can tell the server how much time has passed or that verification succeeded.
 */
const HeartbeatBody = z.object({
  lecture_id: z.string().uuid(),
  /** Audit only. Recorded, compared for skew, never used to compute anything. */
  client_clock: z.string().datetime().optional(),
  /** Audit only. A collision count is an anti-sharing signal, not a verification input. */
  device_fingerprint: z.string().max(200).optional(),
});

export const POST = route(async (request: Request) => {
  const student = await requireStudent();

  const raw: unknown = await request.json().catch(() => ({}));
  const body = HeartbeatBody.parse(raw);

  const lecture = await loadLecture(body.lecture_id);
  if (!lecture) {
    return fail(404, "NO_SUCH_LECTURE", "That lecture does not exist.");
  }
  if (lecture.attendance_source === "NETWORK") {
    return fail(409, "NETWORK_SOURCE_AUTHORITATIVE", "This lecture is monitored by verified campus network observations.");
  }

  // A beat that will OPEN an interval is a resume, and a resume is one of the three points
  // where identity is re-established. Derived server-side, never asked of the client.
  const occasion = await heartbeatOccasion(student, lecture);
  const { outcome, ipHash } = await verifyStudent(student, lecture, occasion);

  const result = await rpc(serviceClient(), "ivb_heartbeat", {
    p_student_id: student.studentId,
    p_lecture_id: body.lecture_id,
    // A verdict, not a duration and not a timestamp. The engine decides what that verdict
    // costs; this route only reports whether the chain passed.
    p_verification_status: outcome.passed ? "PASS" : "FAIL",
    p_verification_method: outcome.methodLabel,
    p_failure_reason: outcome.reason,
    p_client_ip_hash: ipHash,
    p_device_fingerprint_hash: body.device_fingerprint ? keyedHash(body.device_fingerprint) : null,
    p_client_clock: body.client_clock ?? null,
  });

  if (!result.ok) {
    return fail(409, result.error ?? "REFUSED", result.message ?? "Could not record that heartbeat.");
  }

  // Logged after the fact so a tampered request still gets a correct, honest answer —
  // the point is that the forged field changed nothing, not that it was rejected loudly.
  await recordTamperAttempt(result.payload?.attendance_session_id ?? null, detectTamper(raw));

  return json({
    ...result.payload,
    // The chain's per-method detail, so the student can see WHY it is paused and which
    // checks are merely not enabled yet.
    verification: outcome.results,
    heartbeat_period_seconds: HEARTBEAT_PERIOD_SECONDS,
  });
});
