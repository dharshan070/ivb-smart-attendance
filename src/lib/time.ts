/**
 * Time formatting and duration display.
 *
 * RULE: the server clock is the only clock that produces a value used in a calculation.
 * Nothing in this file computes attendance. Every function here takes a value the SERVER
 * already produced and turns it into something a human can read.
 *
 * This module is safe to import from client components — it formats, it never decides.
 */

/**
 * The one and only display timezone. Never format a date with the browser's implicit
 * locale: a student in a different timezone, or a phone with the wrong region set, must
 * still see the lecture's real Asia/Kolkata times.
 */
export const DISPLAY_TIME_ZONE = "Asia/Kolkata";

const TIME_FORMAT = new Intl.DateTimeFormat("en-IN", {
  timeZone: DISPLAY_TIME_ZONE,
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});

const TIME_FORMAT_24 = new Intl.DateTimeFormat("en-GB", {
  timeZone: DISPLAY_TIME_ZONE,
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

const DATE_FORMAT = new Intl.DateTimeFormat("en-IN", {
  timeZone: DISPLAY_TIME_ZONE,
  day: "numeric",
  month: "short",
  year: "numeric",
});

const DATE_FORMAT_SHORT = new Intl.DateTimeFormat("en-IN", {
  timeZone: DISPLAY_TIME_ZONE,
  day: "numeric",
  month: "short",
});

const DATETIME_FORMAT = new Intl.DateTimeFormat("en-IN", {
  timeZone: DISPLAY_TIME_ZONE,
  day: "numeric",
  month: "short",
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});

const TIMESTAMP_FORMAT = new Intl.DateTimeFormat("en-GB", {
  timeZone: DISPLAY_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});

function toDate(value: string | Date): Date {
  return value instanceof Date ? value : new Date(value);
}

/** "10:00 am" */
export function formatTime(value: string | Date): string {
  return TIME_FORMAT.format(toDate(value)).toLowerCase();
}

/** "10:00" — for axis ticks and dense tables. */
export function formatTime24(value: string | Date): string {
  return TIME_FORMAT_24.format(toDate(value));
}

/** "1 Sep 2026" */
export function formatDate(value: string | Date): string {
  return DATE_FORMAT.format(toDate(value));
}

/** "1 Sep" */
export function formatDateShort(value: string | Date): string {
  return DATE_FORMAT_SHORT.format(toDate(value));
}

/** "1 Sep, 10:00 am" */
export function formatDateTime(value: string | Date): string {
  return DATETIME_FORMAT.format(toDate(value));
}

/** "01/09/2026, 10:00:00" — audit log precision. */
export function formatTimestamp(value: string | Date): string {
  return TIMESTAMP_FORMAT.format(toDate(value));
}

/** "10:00 am – 5:00 pm" */
export function formatTimeRange(start: string | Date, end: string | Date): string {
  return `${formatTime(start)} – ${formatTime(end)}`;
}

/**
 * "4h 30m" — the house format for every duration in the product.
 * Seconds are shown only below one minute, where "0m" would read as nothing at all.
 */
export function formatDuration(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);

  if (hours === 0 && minutes === 0) return `${seconds}s`;
  if (hours === 0) return `${minutes}m`;
  return `${hours}h ${minutes}m`;
}

/** "4:30:00" — for the live ticker where the second hand matters. */
export function formatClock(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

/**
 * "2 minutes ago" — used only for "last heartbeat" ages on the faculty live view,
 * where staleness is the point.
 */
export function formatAge(fromIso: string, nowIso: string): string {
  const seconds = Math.max(0, Math.floor((new Date(nowIso).getTime() - new Date(fromIso).getTime()) / 1000));
  if (seconds < 10) return "just now";
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${minutes % 60}m ago`;
}

/**
 * Position of an instant inside a lecture window, as a 0..1 fraction.
 * Layout only — used to place the lunch band and the "now" marker on the timeline.
 * It never contributes to a percentage the student is graded on.
 */
export function fractionOfWindow(instant: string, startAt: string, endAt: string): number {
  const start = new Date(startAt).getTime();
  const end = new Date(endAt).getTime();
  if (end <= start) return 0;
  const at = new Date(instant).getTime();
  return Math.min(1, Math.max(0, (at - start) / (end - start)));
}

/**
 * Turn a `datetime-local` value typed in the faculty form into an absolute instant.
 *
 * The browser gives us "2026-09-01T10:00" with no zone. Faculty are entering an
 * Asia/Kolkata wall-clock time, so that is what we resolve it against — NOT the
 * browser's timezone, which would silently shift the lecture for a laptop set to
 * the wrong region. The result is an absolute instant, which is what the database
 * stores.
 */
export function localInputToInstant(value: string, timeZone: string = DISPLAY_TIME_ZONE): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value);
  if (!match) throw new Error(`Not a datetime-local value: ${value}`);
  const [, y, mo, d, h, mi] = match as unknown as [string, string, string, string, string, string];

  // Guess the instant as if the wall clock were UTC, then correct by the offset the
  // target zone actually had at that moment.
  const guess = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi));
  const offset = zoneOffsetMs(new Date(guess), timeZone);
  return new Date(guess - offset).toISOString();
}

/** Render an absolute instant back into a `datetime-local` field in the display zone. */
export function instantToLocalInput(iso: string, timeZone: string = DISPLAY_TIME_ZONE): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(new Date(iso));

  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? "00";
  // en-CA renders midnight as "24"; normalise it.
  const hour = get("hour") === "24" ? "00" : get("hour");
  return `${get("year")}-${get("month")}-${get("day")}T${hour}:${get("minute")}`;
}

/** How far ahead of UTC `timeZone` was at `instant`, in milliseconds. */
function zoneOffsetMs(instant: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(instant);

  const get = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour") % 24, get("minute"), get("second"));
  return asUtc - instant.getTime();
}
