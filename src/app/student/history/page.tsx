import type { Metadata } from "next";

import { Card, CardBody, Data, EmptyState, StatLabel } from "@/components/ui";
import { ProgressBar, TonePill } from "@/components/ui/progress";
import { requireStudentPage } from "@/lib/auth/context";
import { resultTone } from "@/lib/status";
import { serviceClient } from "@/lib/supabase/service";
import { rpc, type HistoryEntry } from "@/lib/supabase/rpc";
import { formatDate, formatDuration } from "@/lib/time";
import { DISPLAY_TIME_ZONE } from "@/lib/time";

export const metadata: Metadata = { title: "History · IVB Smart Attendance" };
export const dynamic = "force-dynamic";

const MONTH_FORMAT = new Intl.DateTimeFormat("en-IN", {
  timeZone: DISPLAY_TIME_ZONE,
  month: "long",
  year: "numeric",
});

export default async function HistoryPage() {
  const student = await requireStudentPage();
  const client = serviceClient();

  const [history, summary] = await Promise.all([
    rpc(client, "ivb_student_history", { p_student_id: student.studentId }),
    rpc(client, "ivb_student_summary", { p_student_id: student.studentId }),
  ]);

  // Grouped by month in the display timezone — never the browser's.
  const groups = new Map<string, HistoryEntry[]>();
  for (const entry of history) {
    const month = MONTH_FORMAT.format(new Date(entry.start_at));
    groups.set(month, [...(groups.get(month) ?? []), entry]);
  }

  return (
    <>
      <h1 className="text-headline-lg font-geist text-on-surface">History</h1>

      <Card>
        <CardBody className="flex flex-col gap-md">
          <StatLabel>Overall attendance</StatLabel>
          <div className="flex flex-col gap-sm">
            <Data className="text-headline-lg text-on-surface">{summary.overall_percentage}%</Data>
            <ProgressBar percentage={summary.overall_percentage} requiredPercentage={75} />
            <p className="text-body-md text-on-surface-variant">
              {formatDuration(summary.verified_seconds)} verified out of{" "}
              {formatDuration(summary.countable_seconds)} countable, across completed lectures. A
              lecture still running is not counted here.
            </p>
          </div>

          <div className="grid grid-cols-3 gap-sm border-t border-hairline pt-sm">
            <Figure label="Present" value={summary.present} />
            <Figure label="Absent" value={summary.absent} />
            <Figure label="Lectures" value={summary.lectures_completed} />
          </div>
        </CardBody>
      </Card>

      {history.length === 0 ? (
        <EmptyState
          icon="receipt_long"
          title="Nothing here yet"
          body="Every guest lecture you attend appears here with the time you earned, the time that was required, and the result."
        />
      ) : (
        [...groups.entries()].map(([month, entries]) => (
          <section key={month} className="flex flex-col gap-sm">
            <h2 className="px-xs text-label-caps uppercase text-on-surface-variant">{month}</h2>

            <Card>
              <CardBody className="p-0">
                {entries.map((entry) => (
                  <article
                    key={entry.attendance_session_id}
                    className="flex flex-col gap-sm border-b border-hairline px-md py-sm last:border-b-0"
                  >
                    <div className="flex items-start justify-between gap-md">
                      <div className="flex min-w-0 flex-col gap-xs">
                        <span className="truncate text-body-md text-on-surface">{entry.title}</span>
                        <Data className="text-label-caps text-on-surface-variant">
                          {formatDate(entry.start_at)}
                        </Data>
                      </div>
                      <div className="flex shrink-0 flex-col items-end gap-xs">
                        <Data className="text-on-surface">{entry.percentage}%</Data>
                        {entry.is_final ? (
                          <TonePill tone={resultTone(entry.result)} label={entry.result ?? "—"} />
                        ) : (
                          <TonePill tone="paused" label="In progress" />
                        )}
                      </div>
                    </div>

                    {/*
                      The gap, stated plainly. A student marked absent should be able to see
                      exactly how far short they fell, not just be told the verdict.
                    */}
                    <p className="text-body-md text-on-surface-variant">
                      <Data>{formatDuration(entry.verified_seconds)}</Data> verified of{" "}
                      <Data>{formatDuration(entry.required_seconds)}</Data> required
                      {entry.result === "ABSENT" && entry.verified_seconds < entry.required_seconds && (
                        <>
                          {" — short by "}
                          <Data className="text-status-absent">
                            {formatDuration(entry.required_seconds - entry.verified_seconds)}
                          </Data>
                        </>
                      )}
                      .
                    </p>
                  </article>
                ))}
              </CardBody>
            </Card>
          </section>
        ))
      )}
    </>
  );
}

function Figure({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex flex-col">
      <StatLabel>{label}</StatLabel>
      <Data className="text-on-surface">{value}</Data>
    </div>
  );
}
