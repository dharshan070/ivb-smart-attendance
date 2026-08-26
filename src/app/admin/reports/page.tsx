import Link from "next/link";
import type { Metadata } from "next";

import { Card, CardBody, CardHeader, Data, EmptyState, StatLabel, cx } from "@/components/ui";
import { ProgressBar, TonePill } from "@/components/ui/progress";
import { requireCapabilityPage } from "@/lib/auth/context";
import { CAPABILITIES } from "@/lib/auth/capabilities";
import { serviceClient } from "@/lib/supabase/service";
import { rpc } from "@/lib/supabase/rpc";
import { formatDate, formatDuration } from "@/lib/time";

export const metadata: Metadata = { title: "Reports · IVB Smart Attendance" };
export const dynamic = "force-dynamic";

export default async function ReportsPage({ searchParams }: PageProps<"/admin/reports">) {
  const staff = await requireCapabilityPage(CAPABILITIES.VIEW_ALL_REPORTS);
  const params = await searchParams;

  const selectedClass = typeof params.class === "string" && params.class !== "" ? params.class : null;

  const report = await rpc(serviceClient(), "ivb_attendance_report", {
    p_actor_id: staff.facultyId,
    p_from: null,
    p_to: null,
    p_class: selectedClass,
  });

  const lectures = report.lectures ?? [];
  const students = report.students ?? [];
  const classes = (report.classes ?? []).filter(Boolean).sort();

  // Weighted by seconds, like every other aggregate in this system: averaging per-lecture
  // percentages would let a two-hour seminar outweigh a seven-hour day.
  const totalVerified = students.reduce((sum, row) => sum + Number(row.verified_seconds), 0);
  const totalCountable = students.reduce((sum, row) => sum + Number(row.countable_seconds), 0);
  const overall = totalCountable > 0 ? Math.round((totalVerified / totalCountable) * 10000) / 100 : 0;

  const atRisk = students.filter((row) => row.percentage < 75);

  return (
    <>
      <header className="flex flex-col gap-xs">
        <h1 className="text-headline-lg font-geist text-on-surface">Reports</h1>
        <p className="max-w-2xl text-body-md text-on-surface-variant">
          Attendance across every finalised lecture. A lecture still running is not counted —
          including it would drag every figure down all morning and creep it back up all
          afternoon, which is accurate about nothing.
        </p>
      </header>

      {/* ---- Class filter ---- */}
      {classes.length > 0 && (
        <nav className="flex flex-wrap gap-sm">
          <FilterChip href="/admin/reports" label="All classes" active={selectedClass === null} />
          {classes.map((name) => (
            <FilterChip
              key={name}
              href={`/admin/reports?class=${encodeURIComponent(name)}`}
              label={name}
              active={selectedClass === name}
            />
          ))}
        </nav>
      )}

      {students.length === 0 ? (
        <EmptyState
          icon="summarize"
          title="Nothing to report yet"
          body="Figures appear here once a lecture has been finalised — either by reaching its end time or by faculty stopping it."
        />
      ) : (
        <>
          {/* ---- Headline ---- */}
          <section className="grid grid-cols-2 gap-sm lg:grid-cols-4">
            <Tile label="Overall attendance" value={`${overall}%`} accent />
            <Tile label="Students" value={String(students.length)} />
            <Tile label="Lectures" value={String(lectures.length)} />
            <Tile
              label="Below 75%"
              value={String(atRisk.length)}
              tone={atRisk.length > 0 ? "warn" : undefined}
            />
          </section>

          {/* ---- By student, worst first ---- */}
          <Card>
            <CardHeader>
              <span className="text-body-md text-on-surface">By student</span>
              <Data className="text-label-caps uppercase text-on-surface-variant">
                lowest first
              </Data>
            </CardHeader>
            <CardBody className="p-0">
              <div className="overflow-x-auto">
                <table className="w-full min-w-[680px] border-collapse">
                  <thead>
                    <tr className="border-b border-hairline">
                      <Th>Roll</Th>
                      <Th>Name</Th>
                      <Th>Class</Th>
                      <Th align="right">Verified</Th>
                      <Th align="right">Present</Th>
                      <Th align="right">Attendance</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {students.map((row) => (
                      <tr
                        key={row.student_id}
                        className="border-b border-hairline transition-colors last:border-b-0 hover:bg-surface-raised"
                      >
                        <Td>
                          <Data className="text-on-surface">{row.roll_number}</Data>
                        </Td>
                        <Td>
                          <span className="text-body-md text-on-surface">{row.full_name}</span>
                        </Td>
                        <Td>
                          <span className="text-body-md text-on-surface-variant">
                            {row.class_name ?? "—"}
                          </span>
                        </Td>
                        <Td align="right">
                          <Data className="text-on-surface-variant">
                            {formatDuration(Number(row.verified_seconds))}
                          </Data>
                        </Td>
                        <Td align="right">
                          <Data className="text-on-surface-variant">
                            {row.present}/{row.lectures}
                          </Data>
                        </Td>
                        <Td align="right">
                          <div className="flex items-center justify-end gap-sm">
                            <div className="hidden w-24 sm:block">
                              <ProgressBar
                                percentage={Number(row.percentage)}
                                requiredPercentage={75}
                                tone={Number(row.percentage) >= 75 ? "counting" : "absent"}
                              />
                            </div>
                            <Data
                              className={cx(
                                "w-16 text-right",
                                Number(row.percentage) >= 75 ? "text-on-surface" : "text-status-absent",
                              )}
                            >
                              {row.percentage}%
                            </Data>
                          </div>
                        </Td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </CardBody>
          </Card>

          {/* ---- By lecture ---- */}
          <Card>
            <CardHeader>
              <span className="text-body-md text-on-surface">By lecture</span>
            </CardHeader>
            <CardBody className="p-0">
              <ul>
                {lectures.map((lecture) => (
                  <li key={lecture.id}>
                    <Link
                      href={`/faculty/lectures/${lecture.id}`}
                      className="flex flex-wrap items-center justify-between gap-md border-b border-hairline px-md py-sm transition-colors last:border-b-0 hover:bg-surface-raised"
                    >
                      <div className="flex min-w-0 flex-col gap-xs">
                        <span className="flex flex-wrap items-center gap-sm">
                          <span className="truncate text-body-md text-on-surface">{lecture.title}</span>
                          {lecture.stopped_early && <TonePill tone="paused" label="Stopped early" />}
                          {lecture.finalised === 0 && lecture.joined > 0 && (
                            <TonePill tone="idle" label="Not final" />
                          )}
                        </span>
                        <Data className="text-label-caps text-on-surface-variant">
                          {formatDate(lecture.start_at)}
                          {lecture.faculty_name ? ` · ${lecture.faculty_name}` : ""}
                          {` · ${formatDuration(lecture.countable_total_seconds)} countable`}
                          {` · ${lecture.attendance_threshold}% required`}
                        </Data>
                      </div>
                      <Data className="shrink-0 text-body-md text-on-surface-variant">
                        {lecture.present} present · {lecture.absent} absent · {lecture.joined} joined
                      </Data>
                    </Link>
                  </li>
                ))}
              </ul>
            </CardBody>
          </Card>
        </>
      )}
    </>
  );
}

function FilterChip({ href, label, active }: { href: string; label: string; active: boolean }) {
  return (
    <Link
      href={href}
      className={cx(
        "rounded-full border px-md py-xs text-label-caps uppercase transition-colors",
        active
          ? "border-primary bg-primary/15 text-primary"
          : "border-hairline text-on-surface-variant hover:bg-surface-raised",
      )}
    >
      {label}
    </Link>
  );
}

function Tile({
  label,
  value,
  accent = false,
  tone,
}: {
  label: string;
  value: string;
  accent?: boolean;
  tone?: "warn";
}) {
  return (
    <Card>
      <CardBody className="flex flex-col gap-xs">
        <StatLabel>{label}</StatLabel>
        <Data
          className={cx(
            "text-headline-lg",
            tone === "warn" ? "text-status-absent" : accent ? "text-primary" : "text-on-surface",
          )}
        >
          {value}
        </Data>
      </CardBody>
    </Card>
  );
}

function Th({ children, align = "left" }: { children: React.ReactNode; align?: "left" | "right" }) {
  return (
    <th
      className={cx(
        "px-md py-sm text-label-caps uppercase text-on-surface-variant",
        align === "right" ? "text-right" : "text-left",
      )}
    >
      {children}
    </th>
  );
}

function Td({ children, align = "left" }: { children: React.ReactNode; align?: "left" | "right" }) {
  return <td className={cx("px-md py-sm", align === "right" ? "text-right" : "text-left")}>{children}</td>;
}

