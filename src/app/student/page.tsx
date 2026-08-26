import Link from "next/link";

import { Card, CardBody, CardHeader, Data, EmptyState, Icon, StatLabel } from "@/components/ui";
import { ProgressBar, StatusPill, TonePill } from "@/components/ui/progress";
import { requireStudentPage } from "@/lib/auth/context";
import { resultTone, type AttendanceStatus } from "@/lib/status";
import { serviceClient } from "@/lib/supabase/service";
import { rpc } from "@/lib/supabase/rpc";
import { formatDateShort, formatDuration, formatTimeRange } from "@/lib/time";

export const dynamic = "force-dynamic";

export default async function StudentHome() {
  const student = await requireStudentPage();
  const client = serviceClient();
  const { profile } = student;

  const [{ lecture }, summary, history] = await Promise.all([
    rpc(client, "ivb_active_lecture", { p_student_id: student.studentId }),
    rpc(client, "ivb_student_summary", { p_student_id: student.studentId }),
    rpc(client, "ivb_student_history", { p_student_id: student.studentId }),
  ]);

  const liveEntry = lecture ? history.find((entry) => entry.lecture_id === lecture.id) : undefined;

  return (
    <>
      <section className="flex flex-col gap-xs">
        <h1 className="text-headline-lg font-geist text-on-surface">{profile.full_name}</h1>
        <p className="text-body-md text-on-surface-variant">
          <Data>{profile.roll_number}</Data>
          {profile.class_name ? ` · ${profile.class_name}` : ""}
          {profile.department ? ` · ${profile.department}` : ""}
        </p>
      </section>

      {/* ---- The live lecture ---- */}
      {lecture ? (
        <Card accent>
          <CardHeader>
            <span className="flex items-center gap-sm">
              <span className="relative flex h-2 w-2">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-primary opacity-75" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-primary" />
              </span>
              <span className="text-label-caps uppercase tracking-wider text-primary">Live now</span>
            </span>
            <Data className="text-label-caps text-on-surface-variant">
              {formatTimeRange(lecture.start_at, lecture.end_at)}
            </Data>
          </CardHeader>

          <CardBody className="flex flex-col gap-md">
            <div className="flex flex-col gap-xs">
              <h2 className="text-headline-md font-geist text-on-surface">{lecture.title}</h2>
              {lecture.faculty_name && (
                <p className="flex items-center gap-xs text-body-md text-on-surface-variant">
                  <Icon name="person" size={16} />
                  {lecture.faculty_name}
                </p>
              )}
            </div>

            {liveEntry ? (
              <div className="flex flex-col gap-xs pt-sm">
                <div className="mb-1 flex items-end justify-between">
                  <span className="text-body-md text-on-surface">Session progress</span>
                  <Data className="text-on-surface">{liveEntry.percentage}%</Data>
                </div>
                <ProgressBar
                  percentage={liveEntry.percentage}
                  requiredPercentage={Number(lecture.attendance_threshold)}
                  tone={liveEntry.percentage >= Number(lecture.attendance_threshold) ? "counting" : "paused"}
                />
                <div className="mt-1 flex items-center justify-between">
                  <StatusPill status={liveEntry.status as AttendanceStatus} showDot={false} />
                  <span className="text-label-caps uppercase text-on-surface-variant">
                    {lecture.attendance_threshold}% required
                  </span>
                </div>
              </div>
            ) : (
              <p className="text-body-md text-on-surface-variant">
                You have not joined yet. You need{" "}
                <Data className="text-on-surface">{formatDuration(lecture.required_seconds)}</Data> of verified
                presence out of{" "}
                <Data className="text-on-surface">{formatDuration(lecture.countable_total_seconds)}</Data>.
              </p>
            )}

            <Link
              href="/student/session"
              className="mt-sm flex h-12 w-full items-center justify-center gap-sm rounded-control bg-primary text-label-caps uppercase text-on-primary transition-colors hover:bg-primary-hover"
            >
              {liveEntry ? "Open session" : "Join this lecture"}
              <Icon name="arrow_forward" size={18} />
            </Link>
          </CardBody>
        </Card>
      ) : (
        <EmptyState
          icon="timer"
          title="No live lecture right now"
          body="When a guest lecture starts, it appears here with the time you have earned and the time you still need."
        />
      )}

      {/* ---- Headline figures ---- */}
      <section className="grid grid-cols-2 gap-sm">
        <Card>
          <CardBody className="flex flex-col gap-xs">
            <StatLabel>
              <Icon name="bar_chart" size={16} />
              Overall attendance
            </StatLabel>
            <Data className="mt-1 text-headline-lg text-on-surface">{summary.overall_percentage}%</Data>
            <span className="text-label-caps uppercase text-on-surface-variant">
              across completed lectures
            </span>
          </CardBody>
        </Card>

        <Card>
          <CardBody className="flex flex-col gap-xs">
            <StatLabel>
              <Icon name="history_edu" size={16} />
              Lectures present
            </StatLabel>
            <Data className="mt-1 text-headline-lg text-on-surface">
              {summary.present}
              <span className="text-headline-sm text-on-surface-variant"> / {summary.lectures_completed}</span>
            </Data>
            <span className="text-label-caps uppercase text-on-surface-variant">
              {formatDuration(summary.verified_seconds)} verified
            </span>
          </CardBody>
        </Card>
      </section>

      {/* ---- Recent ---- */}
      {history.length > 0 && (
        <section className="flex flex-col gap-sm">
          <div className="flex items-center justify-between px-xs">
            <h3 className="text-headline-sm font-geist text-on-surface">Recent</h3>
            <Link href="/student/history" className="text-body-md text-on-surface-variant hover:text-primary">
              All history
            </Link>
          </div>

          <Card>
            <CardBody className="p-0">
              {history.slice(0, 4).map((entry) => (
                <div
                  key={entry.attendance_session_id}
                  className="flex items-center justify-between gap-md border-b border-hairline px-md py-sm last:border-b-0"
                >
                  <div className="flex min-w-0 flex-col gap-xs">
                    <span className="truncate text-body-md text-on-surface">{entry.title}</span>
                    <Data className="text-label-caps text-on-surface-variant">
                      {formatDateShort(entry.start_at)}
                    </Data>
                  </div>
                  <div className="flex shrink-0 items-center gap-md">
                    <Data className="text-on-surface">{entry.percentage}%</Data>
                    {entry.is_final ? (
                      <TonePill tone={resultTone(entry.result)} label={entry.result ?? "—"} />
                    ) : (
                      <TonePill tone="paused" label="In progress" />
                    )}
                  </div>
                </div>
              ))}
            </CardBody>
          </Card>
        </section>
      )}
    </>
  );
}
