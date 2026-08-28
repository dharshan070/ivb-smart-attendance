"use client";

import { useCallback, useEffect, useState } from "react";

import { Button, Card, CardBody, CardHeader, Data, Icon, Input, StatLabel, cx } from "@/components/ui";
import { StatusPill, TonePill } from "@/components/ui/progress";
import { resultTone, type AttendanceStatus } from "@/lib/status";
import type { AttendanceOverride, LectureRegister, RegisterRow } from "@/lib/supabase/rpc";
import { formatDuration, formatTimeRange, formatTimestamp } from "@/lib/time";

/** The grace window, mirrored for DISPLAY only. The engine's copy in SQL is the authority. */
const GRACE_SECONDS = 90;
const REFRESH_MS = 15_000;

export function LectureConsole({ initial }: { initial: LectureRegister }) {
  const [register, setRegister] = useState(initial);
  const [busy, setBusy] = useState<null | "start" | "stop">(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmingStop, setConfirmingStop] = useState(false);

  // Read straight off the register rather than from `lecture` below, because hooks run
  // before that line and a hook cannot depend on something declared after it.
  const lectureId = register.lecture?.id ?? "";

  // Marks are kept SEPARATE from the register on purpose. They are a different kind of
  // fact — given rather than measured — and merging them into RegisterRow would make it
  // easy to render one where the other belongs.
  const [marks, setMarks] = useState<AttendanceOverride[]>([]);

  // Bumped by the row that just recorded a mark. An effect keyed on it re-reads from the
  // server rather than the row patching local state — the register is server-derived and
  // a mark is no exception.
  const [marksVersion, setMarksVersion] = useState(0);

  useEffect(() => {
    if (!lectureId) return;
    let active = true;

    // Nothing sets state synchronously here: every setMarks sits after an await, so this
    // subscribes to an external system rather than kicking off a cascading render.
    void (async () => {
      try {
        const response = await fetch(`/api/faculty/lectures/${lectureId}/override`);
        if (!response.ok || !active) return;

        const body = (await response.json()) as { overrides?: AttendanceOverride[] };
        if (active) setMarks(body.overrides ?? []);
      } catch {
        // A register that renders without the marks is still correct — every measured
        // number is there. Failing the whole page over the annotation would be worse.
      }
    })();

    return () => {
      active = false;
    };
  }, [lectureId, marksVersion]);

  const lecture = register.lecture!;
  const students = register.students ?? [];
  const summary = register.summary;
  const isRunning = lecture.status === "ACTIVE" || lecture.status === "LUNCH_BREAK";
  const isStopped = Boolean(lecture.stopped_at);

  const refresh = useCallback(async () => {
    try {
      const response = await fetch(`/api/faculty/lectures/${lecture.id}/live`);
      if (response.ok) setRegister((await response.json()) as LectureRegister);
    } catch {
      // A failed poll leaves the last known figures on screen rather than blanking them.
      // Stale-but-labelled beats empty.
    }
  }, [lecture.id]);

  useEffect(() => {
    if (!isRunning) return;
    const timer = setInterval(() => void refresh(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [isRunning, refresh]);

  async function control(action: "start" | "stop") {
    setBusy(action);
    setError(null);
    try {
      const response = await fetch(`/api/faculty/lectures/${lecture.id}/${action}`, { method: "POST" });
      const body = (await response.json()) as { message?: string };
      if (!response.ok) {
        setError(body.message ?? `Could not ${action} the lecture.`);
        return;
      }
      setConfirmingStop(false);
      await refresh();
    } catch {
      setError("Could not reach the server.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="flex flex-col gap-lg">
      {/* ---- Header ---- */}
      <Card accent={isRunning}>
        <CardBody className="flex flex-col gap-md md:flex-row md:items-center md:justify-between">
          <div className="flex flex-col gap-xs">
            <div className="flex flex-wrap items-center gap-sm">
              <h1 className="text-headline-md font-geist text-on-surface">{lecture.title}</h1>
              <TonePill
                tone={
                  lecture.status === "ACTIVE"
                    ? "counting"
                    : lecture.status === "LUNCH_BREAK"
                      ? "break"
                      : lecture.status === "CANCELLED"
                        ? "absent"
                        : "idle"
                }
                label={lecture.status.replace("_", " ")}
              />
            </div>
            <Data className="text-label-caps text-on-surface-variant">
              {lecture.faculty_name ? `${lecture.faculty_name} · ` : ""}
              {formatTimeRange(lecture.start_at, lecture.end_at)}
              {lecture.lunch_start_at && lecture.lunch_end_at
                ? ` · lunch ${formatTimeRange(lecture.lunch_start_at, lecture.lunch_end_at)}`
                : ""}
            </Data>
          </div>

          <div className="flex shrink-0 flex-wrap gap-sm">
            {!isStopped && lecture.status === "SCHEDULED" && (
              <Button onClick={() => void control("start")} disabled={busy !== null}>
                <Icon name="play_arrow" size={16} filled />
                {busy === "start" ? "Starting…" : "Start"}
              </Button>
            )}
            {isRunning && (
              <Button variant="danger" onClick={() => setConfirmingStop(true)} disabled={busy !== null}>
                <Icon name="stop" size={16} filled />
                Stop
              </Button>
            )}
            <a
              href={`/api/faculty/lectures/${lecture.id}/export`}
              className="inline-flex h-12 items-center gap-sm rounded-control border border-hairline px-md text-label-caps uppercase text-on-surface transition-colors hover:bg-surface-raised"
            >
              <Icon name="download" size={16} />
              Export CSV
            </a>
          </div>
        </CardBody>
      </Card>

      {error && <p className="text-body-md text-error">{error}</p>}

      {/* ---- Stopping is not reversible, so it is confirmed ---- */}
      {confirmingStop && (
        <Card className="border-status-paused/40">
          <CardBody className="flex flex-col gap-md">
            <p className="flex items-start gap-sm text-body-md text-on-surface">
              <Icon name="warning" size={18} className="mt-0.5 shrink-0 text-status-paused" />
              <span>
                Stopping ends the lecture now and finalises every student&apos;s record. It cannot be
                undone — a correction afterwards is a new entry in the audit log, never an edit.
              </span>
            </p>
            <p className="text-body-md text-on-surface-variant">
              The requirement shrinks with the lecture: students are measured against the time that
              actually ran, not the time you scheduled. Nobody is failed for a lecture you cut short.
            </p>
            <div className="flex gap-md">
              <Button variant="danger" onClick={() => void control("stop")} disabled={busy !== null}>
                {busy === "stop" ? "Stopping…" : "Stop and finalise"}
              </Button>
              <Button variant="ghost" onClick={() => setConfirmingStop(false)}>
                Keep running
              </Button>
            </div>
          </CardBody>
        </Card>
      )}

      {/* ---- The numbers, and where they came from ---- */}
      <section className="grid grid-cols-2 gap-sm lg:grid-cols-4">
        <Tile label="Countable total" value={formatDuration(lecture.countable_total_seconds)} />
        <Tile
          label={`Required at ${lecture.attendance_threshold}%`}
          value={formatDuration(lecture.required_seconds)}
          accent
        />
        <Tile label="Joined" value={String(summary?.joined ?? 0)} />
        <Tile
          label="Counting now"
          value={String(summary?.counting ?? 0)}
          hint={summary?.paused ? `${summary.paused} paused` : undefined}
        />
      </section>

      {isStopped && (
        <p className="flex items-start gap-sm text-body-md text-on-surface-variant">
          <Icon name="info" size={16} className="mt-0.5 shrink-0" />
          <span>
            Stopped at <Data className="text-on-surface">{formatTimestamp(lecture.stopped_at!)}</Data>. The
            countable total was recalculated to {formatDuration(lecture.countable_total_seconds)} and every
            record is final.
          </span>
        </p>
      )}

      {/* ---- The register ---- */}
      <Card>
        <CardHeader>
          <span className="text-body-md text-on-surface">
            {isStopped ? "Final register" : "Live register"}
          </span>
          <span className="flex items-center gap-md">
            {summary && (
              <Data className="text-label-caps uppercase text-on-surface-variant">
                {summary.present} present · {summary.absent} absent
              </Data>
            )}
            {isRunning && (
              <span className="flex items-center gap-xs text-label-caps uppercase text-on-surface-variant">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-primary" />
                Refreshing
              </span>
            )}
          </span>
        </CardHeader>

        <CardBody className="p-0">
          {students.length === 0 ? (
            <p className="px-md py-xl text-center text-body-md text-on-surface-variant">
              Nobody has joined yet.
            </p>
          ) : (
            /* Wide table scrolls inside its own container; the page never scrolls sideways. */
            <div className="overflow-x-auto">
              <table className="w-full min-w-[720px] border-collapse">
                <thead>
                  <tr className="border-b border-hairline">
                    <Th>Roll</Th>
                    <Th>Name</Th>
                    <Th>Status</Th>
                    <Th align="right">Verified</Th>
                    <Th align="right">%</Th>
                    <Th align="right">Last beat</Th>
                    <Th align="right">Result</Th>
                    <Th align="right">Marked</Th>
                    <Th align="right"> </Th>
                  </tr>
                </thead>
                <tbody>
                  {students.map((row) => (
                    <StudentRow
                      key={row.attendance_session_id}
                      row={row}
                      lectureId={lectureId}
                      mark={marks.find((entry) => entry.student_id === row.student_id)}
                      onMarked={() => setMarksVersion((value) => value + 1)}
                    />
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardBody>
      </Card>
    </div>
  );
}

function StudentRow({
  row,
  lectureId,
  mark,
  onMarked,
}: {
  row: RegisterRow;
  lectureId: string;
  mark: AttendanceOverride | undefined;
  onMarked: () => void;
}) {
  const stale = row.heartbeat_age_seconds !== null && row.heartbeat_age_seconds > GRACE_SECONDS;
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState<null | string>(null);
  const [failed, setFailed] = useState<string | null>(null);

  async function record(result: "PRESENT" | "HALF_DAY" | "ABSENT") {
    if (reason.trim() === "") {
      setFailed("Say why. A mark with no reason cannot be explained later.");
      return;
    }

    setSaving(result);
    setFailed(null);

    try {
      const response = await fetch(`/api/faculty/lectures/${lectureId}/override`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ student_id: row.student_id, result, reason }),
      });
      const body = (await response.json()) as { message?: string };

      if (!response.ok) {
        setFailed(body.message ?? "That mark was refused.");
        return;
      }

      setReason("");
      setOpen(false);
      onMarked();
    } catch {
      setFailed("Could not reach the server.");
    } finally {
      setSaving(null);
    }
  }

  return (
    <>
      <tr className="border-b border-hairline transition-colors last:border-b-0 hover:bg-surface-raised">
        <Td>
          <Data className="text-on-surface">{row.roll_number}</Data>
        </Td>
        <Td>
          <span className="text-body-md text-on-surface">{row.full_name}</span>
        </Td>
        <Td>
          <StatusPill status={row.status as AttendanceStatus} />
        </Td>
        <Td align="right">
          <Data className="text-on-surface">{formatDuration(row.verified_seconds)}</Data>
        </Td>
        <Td align="right">
          <Data className="text-on-surface">{row.percentage}%</Data>
        </Td>
        <Td align="right">
          {row.heartbeat_age_seconds === null ? (
            <span className="text-body-md text-on-surface-variant">—</span>
          ) : (
            /* Past the grace window the server has stopped hearing from them, and their time
               stopped accruing at their last confirmed beat — not now. */
            <Data className={cx(stale ? "text-status-paused" : "text-on-surface-variant")}>
              {row.heartbeat_age_seconds}s{stale ? " · stale" : ""}
            </Data>
          )}
        </Td>
        <Td align="right">
          {row.is_final ? (
            <TonePill tone={resultTone(row.result)} label={row.result ?? "—"} />
          ) : (
            <span className="text-body-md text-on-surface-variant">provisional</span>
          )}
        </Td>
        <Td align="right">
          {/* The measured result stays in its own column, untouched. This one is separate on
              purpose: a reader can always see that a mark was GIVEN rather than earned. */}
          {mark ? (
            <span className="flex flex-col items-end gap-xs">
              <TonePill
                tone={mark.result === "ABSENT" ? "absent" : mark.result === "HALF_DAY" ? "paused" : "counting"}
                label={mark.result === "HALF_DAY" ? "Half day" : mark.result === "PRESENT" ? "Present" : "Absent"}
              />
              <span className="text-body-md text-on-surface-variant">
                by {mark.decided_by}
                {mark.revisions > 1 ? ` · ${mark.revisions} changes` : ""}
              </span>
            </span>
          ) : (
            <span className="text-body-md text-on-surface-variant">—</span>
          )}
        </Td>
        <Td align="right">
          <button
            type="button"
            onClick={() => setOpen((value) => !value)}
            className="text-body-md text-primary underline-offset-4 hover:underline"
          >
            {open ? "Cancel" : mark ? "Change" : "Mark"}
          </button>
        </Td>
      </tr>

      {open && (
        <tr className="border-b border-hairline bg-surface-raised">
          <td colSpan={9} className="px-md py-sm">
            <div className="flex flex-col gap-sm">
              <p className="flex items-start gap-sm text-body-md text-on-surface-variant">
                <Icon name="info" size={16} className="mt-0.5 shrink-0" />
                <span>
                  This records a mark <strong>next to</strong> the measured time, which stays
                  as it is. Both are kept, with your name against the mark.
                  {mark ? " The previous mark is kept too." : ""}
                </span>
              </p>

              <Input
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                placeholder="Why — for example: phone battery died at 14:20, confirmed present"
                maxLength={400}
                aria-label={`Reason for marking ${row.full_name}`}
              />

              {failed && (
                <p role="alert" className="flex items-start gap-sm text-body-md text-error">
                  <Icon name="error" size={16} className="mt-0.5 shrink-0" />
                  {failed}
                </p>
              )}

              <div className="flex flex-wrap gap-sm">
                <Button type="button" disabled={saving !== null} onClick={() => void record("PRESENT")}>
                  {saving === "PRESENT" ? "Saving…" : "Present"}
                </Button>
                <Button type="button" variant="ghost" disabled={saving !== null} onClick={() => void record("HALF_DAY")}>
                  {saving === "HALF_DAY" ? "Saving…" : "Half day"}
                </Button>
                <Button type="button" variant="danger" disabled={saving !== null} onClick={() => void record("ABSENT")}>
                  {saving === "ABSENT" ? "Saving…" : "Absent"}
                </Button>
              </div>
            </div>
          </td>
        </tr>
      )}
    </>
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

function Tile({
  label,
  value,
  hint,
  accent = false,
}: {
  label: string;
  value: string;
  hint?: string;
  accent?: boolean;
}) {
  return (
    <Card>
      <CardBody className="flex flex-col gap-xs">
        <StatLabel>{label}</StatLabel>
        <Data className={cx("text-headline-sm", accent ? "text-primary" : "text-on-surface")}>{value}</Data>
        {hint && <span className="text-label-caps uppercase text-status-paused">{hint}</span>}
      </CardBody>
    </Card>
  );
}
