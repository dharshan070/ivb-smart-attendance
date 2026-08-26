import Link from "next/link";

import { Card, CardBody, CardHeader, Data, EmptyState, Icon } from "@/components/ui";
import { TonePill } from "@/components/ui/progress";
import { requireStaffPage } from "@/lib/auth/context";
import { serviceClient } from "@/lib/supabase/service";
import { rpc } from "@/lib/supabase/rpc";
import { formatDate, formatDuration, formatTimeRange } from "@/lib/time";

export const dynamic = "force-dynamic";

const LECTURE_TONE: Record<string, "counting" | "break" | "absent" | "idle"> = {
  ACTIVE: "counting",
  LUNCH_BREAK: "break",
  CANCELLED: "absent",
  COMPLETED: "idle",
  SCHEDULED: "idle",
};

export default async function FacultyHome() {
  const staff = await requireStaffPage();

  // The filter is applied to the QUERY, by the database, from a capability resolved on this
  // request. There is no path here that fetches every lecture and then hides some.
  const { sees_all, lectures } = await rpc(serviceClient(), "ivb_faculty_lectures", {
    p_actor_id: staff.facultyId,
  });

  return (
    <>
      <header className="flex items-center justify-between gap-md">
        <h1 className="text-headline-lg font-geist text-on-surface">
          {sees_all ? "All lectures" : "My lectures"}
        </h1>
        <Link
          href="/faculty/lectures/new"
          className="flex h-10 items-center gap-sm rounded-control bg-primary px-md text-label-caps uppercase text-on-primary transition-colors hover:bg-primary-hover"
        >
          <Icon name="add" size={16} filled />
          New lecture
        </Link>
      </header>

      {lectures.length === 0 ? (
        <EmptyState
          icon="calendar_add_on"
          title="No lectures yet"
          body="Create a guest lecture with its start, end, lunch window and threshold. The system works out the countable total and the time each student must earn."
        />
      ) : (
        <Card>
          <CardHeader>
            <span className="text-body-md text-on-surface">Guest lectures</span>
            <Data className="text-label-caps uppercase text-on-surface-variant">{lectures.length}</Data>
          </CardHeader>
          <CardBody className="p-0">
            <ul>
              {lectures.map((lecture) => (
                <li key={lecture.id}>
                  <Link
                    href={`/faculty/lectures/${lecture.id}`}
                    className="flex items-center justify-between gap-md border-b border-hairline px-md py-sm transition-colors last:border-b-0 hover:bg-surface-raised"
                  >
                    <div className="flex min-w-0 flex-col gap-xs">
                      <span className="flex items-center gap-sm">
                        <span className="truncate text-body-md text-on-surface">{lecture.title}</span>
                        {sees_all && !lecture.is_mine && lecture.faculty_name && (
                          <span className="shrink-0 text-label-caps uppercase text-on-surface-variant">
                            {lecture.faculty_name}
                          </span>
                        )}
                      </span>
                      <Data className="text-label-caps text-on-surface-variant">
                        {formatDate(lecture.start_at)} · {formatTimeRange(lecture.start_at, lecture.end_at)}
                        {" · "}
                        {formatDuration(lecture.countable_total_seconds)} countable
                      </Data>
                    </div>

                    <div className="flex shrink-0 items-center gap-md">
                      <Data className="hidden text-body-md text-on-surface-variant sm:block">
                        {lecture.joined} joined
                      </Data>
                      <Data className="hidden text-body-md text-on-surface-variant md:block">
                        {lecture.attendance_threshold}% required
                      </Data>
                      <TonePill
                        tone={LECTURE_TONE[lecture.status] ?? "idle"}
                        label={lecture.stopped_at ? "Stopped early" : lecture.status.replace("_", " ")}
                      />
                      <Icon name="chevron_right" size={18} className="text-on-surface-variant" />
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          </CardBody>
        </Card>
      )}
    </>
  );
}
