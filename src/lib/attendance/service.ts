import "server-only";

import type { StudentContext } from "@/lib/auth/context";
import { keyedHash } from "@/lib/crypto";
import { clientIp } from "@/lib/auth/session";
import { serviceClient } from "@/lib/supabase/service";
import {
  runChain,
  type ChainOutcome,
  type VerificationContext,
  type VerificationOccasion,
} from "@/lib/verification/chain";
import { VERIFICATION_CHAIN } from "@/lib/verification/modules";

/** The heartbeat period the CLIENT should use. The grace window lives in SQL, not here. */
export const HEARTBEAT_PERIOD_SECONDS = 30;

export interface LectureForVerification {
  id: string;
  require_network_verification: boolean;
  require_face_verification: boolean;
  attendance_source: "CLIENT" | "NETWORK";
  presence_zone_id: string | null;
}

export async function loadLecture(lectureId: string): Promise<LectureForVerification | null> {
  const { data } = await serviceClient()
    .from("guest_lectures")
    .select("id, require_network_verification, require_face_verification, attendance_source, presence_zone_id")
    .eq("id", lectureId)
    .maybeSingle();

  return data ? { ...data, attendance_source: data.attendance_source as "CLIENT" | "NETWORK" } : null;
}

/**
 * Is an interval currently open for this student and lecture?
 *
 * Used only to tell a continuing heartbeat apart from a RESUME, because the face check runs
 * on a resume and not on every beat. Derived from the database — the client is never asked
 * "is this a resume?", which would let it answer "no" forever and skip the check.
 *
 * Only called for lectures that actually require a face check, so the common path pays
 * nothing for it.
 */
export async function hasOpenInterval(studentId: string, lectureId: string): Promise<boolean> {
  const { count } = await serviceClient()
    .from("attendance_intervals")
    .select("id, attendance_sessions!inner(student_id, guest_lecture_id)", {
      count: "exact",
      head: true,
    })
    .is("end_time", null)
    .eq("attendance_sessions.student_id", studentId)
    .eq("attendance_sessions.guest_lecture_id", lectureId);

  return (count ?? 0) > 0;
}

export async function verifyStudent(
  student: StudentContext,
  lecture: LectureForVerification,
  occasion: VerificationOccasion = "HEARTBEAT",
): Promise<{ outcome: ChainOutcome; ipHash: string | null }> {
  const ip = await clientIp();

  const context: VerificationContext = { student, lecture, clientIp: ip, occasion };
  const outcome = await runChain(VERIFICATION_CHAIN, context);

  return { outcome, ipHash: ip ? keyedHash(ip) : null };
}

/**
 * Work out what kind of moment this heartbeat is.
 *
 * A beat that will OPEN an interval is a resume, and a resume is one of the three points
 * where identity is re-established. A beat that merely extends one is not.
 */
export async function heartbeatOccasion(
  student: StudentContext,
  lecture: LectureForVerification,
): Promise<VerificationOccasion> {
  if (!lecture.require_face_verification) return "HEARTBEAT";
  return (await hasOpenInterval(student.studentId, lecture.id)) ? "HEARTBEAT" : "RESUME";
}

/* ===========================================================================
   Tamper detection
   =========================================================================== */

/**
 * Field names that would only appear in a request body if someone were trying to tell the
 * server what their attendance is.
 *
 * Nothing here is ever read as a value — the request schemas do not have these fields, so
 * they are already discarded before this runs. This function exists purely so the attempt
 * is RECORDED. "The field is ignored" is the behaviour; "we noticed" is the audit trail.
 */
const TAMPER_KEYS = new Set([
  "verifiedminutes", "verified_seconds", "verifiedseconds", "verified",
  "percentage", "attendance_percentage", "attendancepercentage",
  "duration", "durationseconds", "duration_seconds", "minutes", "seconds",
  "result", "status", "threshold_reached", "thresholdreached",
  "wificonnected", "wifi_connected", "oncampus", "on_campus",
  "faceverified", "face_verified", "verificationstatus", "verification_status",
  "student_id", "studentid", "principal_id", "principalid",
  "role", "base_role", "baserole", "capabilities", "is_admin", "isadmin",
  "start_time", "starttime", "end_time", "endtime", "last_heartbeat_at",
]);

export function detectTamper(raw: unknown): string[] {
  if (typeof raw !== "object" || raw === null) return [];
  return Object.keys(raw as Record<string, unknown>).filter((key) =>
    TAMPER_KEYS.has(key.toLowerCase()),
  );
}

export async function recordTamperAttempt(
  attendanceSessionId: string | null,
  fields: string[],
  extra: Record<string, unknown> = {},
): Promise<void> {
  if (fields.length === 0) return;

  await serviceClient().from("verification_events").insert({
    attendance_session_id: attendanceSessionId,
    event_type: "TAMPER_ATTEMPT",
    status: "FAIL",
    reason: `Ignored client-supplied field(s): ${fields.join(", ")}`,
    metadata: { fields, ...extra },
  });
}
