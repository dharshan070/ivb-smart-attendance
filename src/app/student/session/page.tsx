import type { Metadata } from "next";

import { EmptyState } from "@/components/ui";
import { requireStudentPage } from "@/lib/auth/context";
import { loadLecture, verifyStudent } from "@/lib/attendance/service";
import { serviceClient } from "@/lib/supabase/service";
import { rpc } from "@/lib/supabase/rpc";
import {
  LiveSession,
  type AttendancePayload,
  type SessionLecture,
  type VerificationResult,
} from "@/app/student/session/LiveSession";

export const metadata: Metadata = { title: "Session · IVB Smart Attendance" };
export const dynamic = "force-dynamic";

/**
 * The live session, rendered server-first.
 *
 * The initial state is fetched here rather than by the client on mount, so the student
 * never sees a zeroed progress ring flash before the real number arrives. A zero that is
 * about to become 53% is still a wrong number shown to someone who is anxious about it.
 */
export default async function SessionPage() {
  const student = await requireStudentPage();
  const client = serviceClient();

  const { lecture } = await rpc(client, "ivb_active_lecture", { p_student_id: student.studentId });

  if (!lecture) {
    return (
      <EmptyState
        icon="timer_off"
        title="No lecture is running"
        body="When a guest lecture starts, this screen shows the time you have earned, the time you still need, and exactly why counting is or is not happening."
      />
    );
  }

  const status = await rpc(client, "ivb_attendance_status", {
    p_student_id: student.studentId,
    p_lecture_id: lecture.id,
  });

  // Run the chain server-side too, so the verification panel is correct on first paint
  // rather than after a round trip.
  const forVerification = await loadLecture(lecture.id);
  const { outcome } = forVerification
    ? await verifyStudent(student, forVerification, lecture.attendance_source === "NETWORK" ? "PUNCH_IN" : undefined)
    : { outcome: { results: [] as VerificationResult[] } };

  return (
    <LiveSession
      lecture={lecture as SessionLecture}
      initialPayload={(status.ok ? status.payload : null) as AttendancePayload | null}
      initialVerification={outcome.results as VerificationResult[]}
    />
  );
}
