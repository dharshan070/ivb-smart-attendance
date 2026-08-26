import { requireStaff } from "@/lib/auth/context";
import { CAPABILITIES } from "@/lib/auth/capabilities";
import { fail, route } from "@/lib/http";
import { serviceClient } from "@/lib/supabase/service";
import { rpc } from "@/lib/supabase/rpc";
import { formatDuration, formatTimestamp } from "@/lib/time";
import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

/**
 * CSV of the attendance register.
 *
 * The export carries the denominator and the requirement alongside each student's verified
 * time, so the file explains itself. A register that shows only "62% — ABSENT" invites an
 * argument nobody can settle six weeks later; one that shows "3h 44m verified of 4h 30m
 * required, from a 6h countable day ending 15:00 because the lecture was stopped early"
 * settles it.
 */
export const GET = route(async (_request: Request, context: RouteContext<"/api/faculty/lectures/[id]/export">) => {
  const staff = await requireStaff();
  const { id } = await context.params;

  // Exporting any register is its own capability, deliberately separate from viewing one.
  const mayExport =
    staff.baseRole === "admin" || staff.capabilities.includes(CAPABILITIES.EXPORT_ATTENDANCE);

  const owns = await rpc(serviceClient(), "ivb_may_manage_lecture", {
    p_actor_id: staff.facultyId,
    p_lecture_id: id,
  });

  if (!owns && !mayExport) {
    return fail(403, "FORBIDDEN", "You do not have access to that register.");
  }

  const result = await rpc(serviceClient(), "ivb_lecture_register", {
    p_actor_id: staff.facultyId,
    p_lecture_id: id,
  });

  if (!result.ok || !result.lecture) {
    return fail(404, "NOT_FOUND", result.message ?? "No such lecture.");
  }

  const lecture = result.lecture;
  const rows = result.students ?? [];

  const header = [
    "roll_number",
    "full_name",
    "class",
    "verified_time",
    "verified_seconds",
    "required_time",
    "required_seconds",
    "countable_total_seconds",
    "percentage",
    "threshold",
    "result",
    "final",
  ];

  const body = rows.map((row) => [
    row.roll_number,
    row.full_name,
    row.class_name ?? "",
    formatDuration(row.verified_seconds),
    String(row.verified_seconds),
    formatDuration(lecture.required_seconds),
    String(lecture.required_seconds),
    String(lecture.countable_total_seconds),
    String(row.percentage),
    String(lecture.attendance_threshold),
    row.result ?? "",
    row.is_final ? "yes" : "no",
  ]);

  const preamble = [
    ["# Lecture", lecture.title],
    ["# Faculty", lecture.faculty_name ?? ""],
    ["# Scheduled", `${formatTimestamp(lecture.start_at)} to ${formatTimestamp(lecture.end_at)}`],
    ["# Effective end", formatTimestamp(lecture.effective_end)],
    ["# Stopped early", lecture.stopped_at ? "yes" : "no"],
    [
      "# Lunch excluded",
      lecture.lunch_start_at && lecture.lunch_end_at
        ? `${formatTimestamp(lecture.lunch_start_at)} to ${formatTimestamp(lecture.lunch_end_at)}`
        : "none",
    ],
    ["# Countable total", formatDuration(lecture.countable_total_seconds)],
    ["# Required", `${formatDuration(lecture.required_seconds)} (${lecture.attendance_threshold}%)`],
    ["# Exported", formatTimestamp(result.server_time ?? new Date().toISOString())],
    ["# Times", "Asia/Kolkata"],
  ];

  const csv = [...preamble, header, ...body].map((line) => line.map(escapeCsv).join(",")).join("\r\n");

  const filename = `attendance-${slug(lecture.title)}-${lecture.start_at.slice(0, 10)}.csv`;

  return new NextResponse(`﻿${csv}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    },
  });
});

/**
 * Quote a CSV field, and neutralise formula injection.
 *
 * A student named "=cmd" or a title beginning with + would otherwise be executed as a
 * formula when the register is opened in Excel. Prefixing with an apostrophe is the
 * standard defence and keeps the value readable.
 */
function escapeCsv(value: string): string {
  const guarded = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(guarded) ? `"${guarded.replaceAll('"', '""')}"` : guarded;
}

function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);
}
