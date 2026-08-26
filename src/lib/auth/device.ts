import "server-only";

import { cookies } from "next/headers";

import {
  DEVICE_NOTICE_COOKIE,
  DEVICE_NOTICE_TTL_MINUTES,
  encodeDeviceNotice,
  type DeviceNotice,
} from "@/lib/auth/device-notice";
import { keyedHash } from "@/lib/crypto";
import { rpc } from "@/lib/supabase/rpc";
import { serviceClient } from "@/lib/supabase/service";

/**
 * Device binding — one student, one device, until staff say otherwise.
 *
 * WHAT THIS PROVES, EXACTLY: that the browser signing in is the browser that was bound.
 * It does not prove who is holding it. A student who hands their phone and PIN to a
 * friend defeats this completely, and no amount of fingerprinting fixes that — identity
 * assurance is FACE's job (see CLAUDE.md). What binding actually buys is the removal of
 * the easy attack: one student signing in as five classmates from the back row, on one
 * laptop, in the time it takes to type five roll numbers.
 *
 * THE FINGERPRINT IS THE STORED RANDOM ID, AND NOTHING ELSE.
 *
 * It is tempting to mix the User-Agent into the hash to make it "harder to forge". Do not.
 * Chrome ships a new major version roughly every four weeks and the UA string moves with
 * it, so a UA-derived fingerprint would unbind every student in the college on a browser
 * update and bury the staff approval queue under work that means nothing. The UA is passed
 * alongside instead, where the database keeps it as a human-readable LABEL so a staff
 * member approving a rebind can see "Android · Chrome" rather than a hex string.
 *
 * Clearing site data therefore produces a new id and a new fingerprint. That is not a hole:
 * the student is refused and has to ask staff, which is the same door everyone else uses.
 * The failure direction is closed, never open.
 */

/**
 * Hash the client's device id under the server pepper, exactly as login_attempts hashes an
 * identifier. The raw id never reaches a table: we need to MATCH devices, never to read a
 * list of them back out of a database dump.
 */
export function deviceFingerprint(deviceId: string | null | undefined): string | null {
  const trimmed = deviceId?.trim();
  return trimmed ? keyedHash(trimmed) : null;
}

/**
 * What the sign-in endpoints send back.
 *
 * A status the form can branch on and a sentence the student can act on — and nothing
 * else. The request id, the kind of block, the fingerprint and the policy in force all
 * stay server-side; the screen learns what it needs from /api/auth/device-status, which
 * reads the httpOnly note rather than trusting anything the page was handed.
 */
export interface DeviceRefusal {
  status: "DEVICE_NOT_BOUND" | "DEVICE_UNIDENTIFIED";
  message: string;
}

/** Leave the note that /login/device reads. Nothing else in the system consumes it. */
async function leaveNotice(notice: DeviceNotice): Promise<void> {
  const store = await cookies();
  store.set(DEVICE_NOTICE_COOKIE, encodeDeviceNotice(notice), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: DEVICE_NOTICE_TTL_MINUTES * 60,
  });
}

/**
 * The gate. Returns null when the student may proceed, or the refusal to send back.
 *
 * MUST be called only after the PIN has been verified. Before that it is an oracle: a
 * caller with no credentials at all could learn which roll numbers have a device on file.
 *
 * A refusal from here is NOT a credential failure and must never be recorded as one — see
 * migration 34 and the DEVICE_NOT_BOUND outcome, which the lockout deliberately ignores.
 */
export async function studentDeviceGate(options: {
  studentId: string;
  deviceId: string | null;
  userAgent: string | null;
}): Promise<DeviceRefusal | null> {
  const decision = await rpc(serviceClient(), "ivb_check_student_device", {
    p_student_id: options.studentId,
    p_fingerprint: deviceFingerprint(options.deviceId),
    p_user_agent: options.userAgent,
  });

  if (decision.decision === "ALLOW") return null;

  if (decision.decision === "BLOCKED") {
    // The browser sent no id — private browsing, storage blocked, or a client that is not
    // the sign-in form. Say what would fix it; the student cannot act on "blocked".
    await leaveNotice({ state: "UNIDENTIFIED" });
    return {
      status: "DEVICE_UNIDENTIFIED",
      message:
        "This browser will not let the site remember your device, so we cannot recognise it. " +
        "Leave private browsing or allow site data for this page, then try again.",
    };
  }

  await leaveNotice({ state: "NOT_BOUND", requestId: decision.request_id });

  return {
    status: "DEVICE_NOT_BOUND",
    message:
      decision.kind === "DEVICE_CHANGE"
        ? "This is not the device you normally sign in on. Staff need to approve it before you can continue."
        : "Signing in again needs staff approval.",
  };
}
