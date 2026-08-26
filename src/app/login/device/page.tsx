import type { Metadata } from "next";
import { cookies } from "next/headers";

import { DeviceNotice, type DeviceState, type PendingRequest } from "@/app/login/device/DeviceNotice";
import { AuthShell } from "@/components/auth/AuthShell";
import { DEVICE_NOTICE_COOKIE, parseDeviceNotice } from "@/lib/auth/device-notice";
import { serviceClient } from "@/lib/supabase/service";

export const metadata: Metadata = { title: "Device approval · IVB Smart Attendance" };

export const dynamic = "force-dynamic";

/**
 * The screen a student lands on when the PIN was right and the device was not.
 *
 * Rendered from the httpOnly note the sign-in endpoint left, so the first paint already
 * shows the real state — no spinner, and no request id travelling through the URL to get
 * there. The client component takes over from that same state and watches for a decision.
 *
 * Someone who navigates here directly, with no note, gets the "nothing is waiting" branch.
 * That is the correct answer rather than an error: this page is not a secret, it just has
 * nothing to say to a browser that was never refused.
 */
export default async function DevicePage() {
  const store = await cookies();
  const notice = parseDeviceNotice(store.get(DEVICE_NOTICE_COOKIE)?.value);

  let state: DeviceState = "NONE";
  let request: PendingRequest | null = null;

  if (notice?.state === "UNIDENTIFIED") {
    state = "UNIDENTIFIED";
  } else if (notice?.state === "NOT_BOUND") {
    state = "NOT_BOUND";

    // Explicit columns, never select(*). The fingerprint hash and the requested user-agent
    // live in this row and neither belongs on a page.
    const { data } = await serviceClient()
      .from("device_rebind_requests")
      .select("status, kind, requested_at, decided_at")
      .eq("id", notice.requestId)
      .maybeSingle();

    if (data) {
      request = {
        status: data.status as PendingRequest["status"],
        kind: data.kind as PendingRequest["kind"],
        requested_at: data.requested_at,
        decided_at: data.decided_at,
      };
    }
  }

  const unidentified = state === "UNIDENTIFIED";
  const approved = request?.status === "APPROVED";

  // The heading has to agree with the body. A page that says "not recognised" above
  // "staff have approved this device" reads as a bug and costs the student their
  // confidence in the answer.
  const title = unidentified
    ? "We cannot identify this browser"
    : approved
      ? "This device is approved"
      : "This device is not recognised";

  const subtitle = unidentified
    ? "Your sign-in details were not the problem."
    : approved
      ? "Sign in again and you are through."
      : "Your roll number and PIN were correct. The device is what needs approving.";

  return (
    <AuthShell
      title={title}
      subtitle={subtitle}
      footnote={
        <p className="text-label-caps uppercase tracking-wider text-outline-variant">
          One account, one device — so attendance belongs to the person who earned it.
        </p>
      }
    >
      <DeviceNotice initialState={state} initialRequest={request} />
    </AuthShell>
  );
}
