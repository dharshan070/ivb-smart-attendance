"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";

import { Button, Icon, StatLabel } from "@/components/ui";
import { formatTimestamp } from "@/lib/time";

/**
 * What a student sees after a correct PIN was refused on an unrecognised device.
 *
 * The honesty rule that shapes this screen: the PIN was RIGHT. Answering "invalid
 * credentials" here would send a student to the office to reset something that was never
 * broken, so the copy says what actually happened, who can fix it, and whether anything is
 * expected of the student — usually nothing, because the request is already raised.
 *
 * Nothing identifying is rendered. No fingerprint, no request id, no policy name, no
 * student name. The screen knows only what /api/auth/device-status returns, and that
 * endpoint reads an httpOnly cookie rather than trusting anything this component hands it.
 */

type RequestStatus = "PENDING" | "APPROVED" | "DENIED" | "CANCELLED";

export interface PendingRequest {
  status: RequestStatus;
  kind: "DEVICE_CHANGE" | "RELOGIN";
  requested_at: string;
  decided_at: string | null;
}

export type DeviceState = "NOT_BOUND" | "UNIDENTIFIED" | "NONE";

interface StatusPayload {
  state: DeviceState;
  request?: PendingRequest | null;
}

/** Slow enough to be invisible to the server, quick enough that a waiting student sees it. */
const POLL_MS = 15_000;

export function DeviceNotice({
  initialState,
  initialRequest,
}: {
  initialState: DeviceState;
  initialRequest: PendingRequest | null;
}) {
  const router = useRouter();
  const [state, setState] = useState<DeviceState>(initialState);
  const [request, setRequest] = useState<PendingRequest | null>(initialRequest);

  // Poll only while something can still change. An approved, denied or absent request is
  // final until the student acts, so the timer stops rather than knocking on an endpoint
  // forever from a tab that was left open.
  const watching = state === "NOT_BOUND" && request?.status === "PENDING";

  useEffect(() => {
    if (!watching) return;

    let cancelled = false;
    const timer = setInterval(async () => {
      try {
        const response = await fetch("/api/auth/device-status", { cache: "no-store" });
        if (!response.ok) return;
        const payload = (await response.json()) as StatusPayload;
        if (cancelled) return;
        setState(payload.state);
        setRequest(payload.request ?? null);

        // The heading lives in the server component. Once a decision lands, ask for it
        // again so the whole page agrees rather than only the half React owns.
        if (payload.request && payload.request.status !== "PENDING") router.refresh();
      } catch {
        // Offline, or the tab was suspended. The next tick tries again; a failed poll must
        // never change what the student is being told.
      }
    }, POLL_MS);

    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [watching, router]);

  if (state === "UNIDENTIFIED") return <BrowserNotIdentified />;
  return <DeviceNotRecognised request={request} />;
}

/* ---------------------------------------------------------------------------
   DEVICE_NOT_BOUND — the PIN was right, the device was not the bound one
   --------------------------------------------------------------------------- */

function DeviceNotRecognised({ request }: { request: PendingRequest | null }) {
  const approved = request?.status === "APPROVED";
  const refused = request?.status === "DENIED";

  return (
    <div className="flex flex-col gap-lg">
      <Explainer icon={approved ? "check_circle" : "smartphone"} tone={approved ? "good" : "neutral"}>
        {approved
          ? "Staff have approved this device. Sign in again and you are through."
          : "Your roll number and PIN were correct. This is simply not the device your account is registered on — one account stays on one device, so nobody can sign in as a classmate."}
      </Explainer>

      {!approved && (
        <section className="flex flex-col gap-sm">
          <StatLabel>What to do</StatLabel>
          <ol className="flex flex-col gap-sm text-body-md text-on-surface-variant">
            <Step n={1}>
              {refused
                ? "Speak to the department office. This device was not approved."
                : "Ask a member of staff to approve this device. Your request is already waiting for them, so there is no form to fill in."}
            </Step>
            <Step n={2}>Stay on this page. It updates by itself once they decide.</Step>
            <Step n={3}>
              If this is your usual phone and nothing has changed, say so — clearing your
              browser data on its own is enough to cause this.
            </Step>
          </ol>
        </section>
      )}

      <RequestState request={request} />

      <Link href="/login" className="w-full">
        <Button variant={approved ? "primary" : "ghost"} className="w-full">
          {approved ? "Sign in" : "Back to sign in"}
        </Button>
      </Link>
    </div>
  );
}

function RequestState({ request }: { request: PendingRequest | null }) {
  if (!request) {
    return (
      <div className="rounded-card border border-dashed border-hairline px-md py-sm">
        <p className="text-body-md text-on-surface-variant">
          Nothing is waiting for staff at the moment. Signing in again is what raises the
          request.
        </p>
      </div>
    );
  }

  const label: Record<RequestStatus, string> = {
    PENDING: "Waiting for staff",
    APPROVED: "Approved",
    DENIED: "Not approved",
    CANCELLED: "Withdrawn",
  };

  const tone: Record<RequestStatus, string> = {
    PENDING: "text-on-surface",
    APPROVED: "text-status-present",
    DENIED: "text-status-absent",
    CANCELLED: "text-on-surface-variant",
  };

  return (
    <div className="flex flex-col gap-xs rounded-card border border-hairline bg-surface-raised px-md py-sm">
      <StatLabel>Your request</StatLabel>
      <p className={`flex items-center gap-sm text-body-lg ${tone[request.status]}`}>
        {label[request.status]}
        {request.status === "PENDING" && (
          <Icon name="hourglass_top" size={16} className="text-on-surface-variant" />
        )}
      </p>
      <p className="text-body-md text-on-surface-variant">
        {request.kind === "RELOGIN" ? "Signing in again" : "New device"} · raised{" "}
        {formatTimestamp(request.requested_at)}
        {request.decided_at ? ` · decided ${formatTimestamp(request.decided_at)}` : ""}
      </p>
    </div>
  );
}

/* ---------------------------------------------------------------------------
   DEVICE_UNIDENTIFIED — no id arrived at all
   --------------------------------------------------------------------------- */

function BrowserNotIdentified() {
  return (
    <div className="flex flex-col gap-lg">
      <Explainer icon="help" tone="neutral">
        This browser will not let the site store the small id we use to recognise your
        device, so there is nothing for us to check against. Nobody needs to approve
        anything here — the browser simply has to be allowed to remember you.
      </Explainer>

      <section className="flex flex-col gap-sm">
        <StatLabel>What to do</StatLabel>
        <ol className="flex flex-col gap-sm text-body-md text-on-surface-variant">
          <Step n={1}>Leave private or incognito browsing and open this page normally.</Step>
          <Step n={2}>Allow cookies and site data for this site, then reload.</Step>
          <Step n={3}>
            If this is a shared or locked-down computer, sign in from your own phone instead.
          </Step>
        </ol>
      </section>

      <Link href="/login" className="w-full">
        <Button className="w-full">Try again</Button>
      </Link>
    </div>
  );
}

/* ---------------------------------------------------------------------------
   Small shared pieces
   --------------------------------------------------------------------------- */

function Explainer({
  icon,
  tone,
  children,
}: {
  icon: string;
  tone: "good" | "neutral";
  children: ReactNode;
}) {
  return (
    <div className="flex items-start gap-sm rounded-card border border-hairline bg-surface-raised px-md py-md">
      <Icon
        name={icon}
        size={22}
        className={tone === "good" ? "mt-0.5 text-status-present" : "mt-0.5 text-on-surface-variant"}
      />
      <p className="text-body-md text-on-surface">{children}</p>
    </div>
  );
}

function Step({ n, children }: { n: number; children: ReactNode }) {
  return (
    <li className="flex gap-sm">
      <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-hairline text-label-caps text-on-surface-variant">
        {n}
      </span>
      <span>{children}</span>
    </li>
  );
}
