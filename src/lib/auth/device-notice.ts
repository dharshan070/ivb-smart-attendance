/**
 * The short-lived note that says why a student was turned away at sign-in.
 *
 * WHY A COOKIE AND NOT A QUERY PARAMETER. The "device not recognised" screen has to know
 * which pending request to report on, and the obvious way — /login/device?request=<uuid> —
 * puts an internal identifier in a URL, where it lands in browser history, in a shared
 * screenshot, and in any referrer header the page later emits. An httpOnly cookie is set by
 * the server, never readable from JavaScript, and never displayed. The student's browser
 * carries it; the student never sees it, and neither does the page.
 *
 * The note grants NOTHING. It is not a session and cannot be exchanged for one: holding it
 * lets a caller ask "has staff decided yet?" about one request, and nothing else. Sign-in
 * still needs the PIN and still needs the bound device.
 *
 * This module is deliberately pure — no next/headers, no database, no server-only import —
 * so the encoding it defines can be tested directly rather than through a live request.
 */

export const DEVICE_NOTICE_COOKIE = "ivb_device_notice";

/**
 * Long enough to walk to the department office and back, short enough that a shared
 * computer does not keep offering someone else's pending request to the next person.
 */
export const DEVICE_NOTICE_TTL_MINUTES = 30;

export type DeviceNotice =
  | { state: "UNIDENTIFIED" }
  | { state: "NOT_BOUND"; requestId: string };

const UNIDENTIFIED_VALUE = "unidentified";
const REQUEST_PREFIX = "request:";

/** Exactly the shape gen_random_uuid() produces, and nothing else. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function encodeDeviceNotice(notice: DeviceNotice): string {
  return notice.state === "UNIDENTIFIED"
    ? UNIDENTIFIED_VALUE
    : `${REQUEST_PREFIX}${notice.requestId}`;
}

/**
 * Parse a cookie the browser sent back.
 *
 * A cookie is client-supplied data, so the uuid is checked against a strict shape before
 * it is allowed anywhere near a query. Anything unrecognised — truncated, edited, left
 * over from an older format — returns null and the screen simply says nothing is pending,
 * which is the same thing it says to someone who arrived with no cookie at all.
 */
export function parseDeviceNotice(value: string | null | undefined): DeviceNotice | null {
  if (!value) return null;
  if (value === UNIDENTIFIED_VALUE) return { state: "UNIDENTIFIED" };

  if (value.startsWith(REQUEST_PREFIX)) {
    const requestId = value.slice(REQUEST_PREFIX.length);
    if (UUID.test(requestId)) return { state: "NOT_BOUND", requestId };
  }

  return null;
}
