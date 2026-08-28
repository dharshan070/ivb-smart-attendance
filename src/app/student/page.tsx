import Link from "next/link";

import { Card, CardBody, CardHeader, Data, EmptyState, Icon, StatLabel } from "@/components/ui";
import { ProgressBar, StatusPill, TonePill } from "@/components/ui/progress";
import { requireStudentPage } from "@/lib/auth/context";
import { resultTone, type AttendanceStatus } from "@/lib/status";
import { serviceClient } from "@/lib/supabase/service";
import { rpc } from "@/lib/supabase/rpc";
import { formatDateShort, formatDuration, formatTimeRange, formatTimestamp } from "@/lib/time";

export const dynamic = "force-dynamic";

/**
 * "In 20 min", "Tomorrow", "Starting now".
 *
 * Rounded deliberately. A student needs to know whether to set off, not a countdown to the
 * second — and the exact instant is printed directly beneath it anyway.
 */
function startsIn(seconds: number): string {
  if (seconds <= 60) return "Starting now";

  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `In ${minutes} min`;

  const hours = Math.round(minutes / 60);
  if (hours < 24) return `In ${hours} h`;

  const days = Math.round(hours / 24);
  return days === 1 ? "Tomorrow" : `In ${days} days`;
}

export default async function StudentHome() {

  const student = await requireStudentPage();
  const client = serviceClient();
  const { profile } = student;

  const [{ lecture }, summary, history, upcoming] = await Promise.all([
    rpc(client, "ivb_active_lecture", { p_student_id: student.studentId }),
    rpc(client, "ivb_student_summary", { p_student_id: student.studentId }),
    rpc(client, "ivb_student_history", { p_student_id: student.studentId }),
    rpc(client, "ivb_upcoming_lectures", { p_student_id: student.studentId }),
  ]);

  // The live one has its own card above; listing it twice would just be noise.
  const scheduled = (upcoming.lectures ?? []).filter((entry) => entry.id !== lecture?.id);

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

      {/* ---- What is coming ---- */}
      {scheduled.length > 0 && (
        <section className="flex flex-col gap-md">
          <StatLabel>
            <Icon name="event_upcoming" size={16} />
            Coming up
          </StatLabel>

          <Card>
            <CardBody className="p-0">
              {scheduled.map((entry) => (
                <div
                  key={entry.id}
                  className="flex flex-col gap-xs border-b border-hairline px-md py-sm last:border-b-0"
                >
                  <div className="flex items-start justify-between gap-md">
                    <span className="min-w-0 text-body-md text-on-surface">{entry.title}</span>
                    {entry.status === "SCHEDULED" ? (
                      <TonePill tone="idle" label={startsIn(entry.starts_in_seconds)} />
                    ) : (
                      <TonePill tone="counting" label="Running" />
                    )}
                  </div>

                  {/* The two times a student actually needs: when to be there, and how long
                      they have to stay to be counted. Both derived on the server. */}
                  <Data className="text-label-caps text-on-surface-variant">
                    {formatTimestamp(entry.start_at)}
                  </Data>

                  <span className="text-body-md text-on-surface-variant">
                    {entry.faculty_name ? entry.faculty_name + " · " : ""}
                    Stay {formatDuration(entry.required_seconds)} of{" "}
                    {formatDuration(entry.countable_total_seconds)} to be marked present
                  </span>

                  {(entry.require_face_verification || entry.require_network_verification) && (
                    <span className="flex flex-wrap items-center gap-sm text-body-md text-status-paused">
                      {entry.require_face_verification && (
                        <span className="flex items-center gap-xs">
                          <Icon name="face" size={14} />
                          Face check — register yours before this starts
                        </span>
                      )}
                      {entry.require_network_verification && (
                        <span className="flex items-center gap-xs">
                          <Icon name="lan" size={14} />
                          College network only
                        </span>
                      )}
                    </span>
                  )}
                </div>
              ))}
            </CardBody>
          </Card>
        </section>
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
