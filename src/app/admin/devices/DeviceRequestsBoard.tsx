"use client";

import { useState } from "react";

import { Button, Card, CardBody, Data, EmptyState, FormError, Icon, Input, StatLabel } from "@/components/ui";
import { TonePill } from "@/components/ui/progress";
import type { StatusTone } from "@/lib/status";
import type { RebindRequest } from "@/lib/supabase/rpc";
import { formatTimestamp } from "@/lib/time";

/**
 * The device change queue.
 *
 * WHAT A DECISION HERE ACTUALLY DOES: it moves a student's account onto the hardware that
 * asked. If the wrong person is standing at the desk, approving hands them the account —
 * which is why this sits behind its own capability rather than under Manage students, and
 * why the screen says out loud that the check is the person in front of you, not anything
 * on this page.
 *
 * The fingerprint is never shown. It is a keyed hash, it would mean nothing to a human,
 * and displaying it would only put the value to replay on a screen in a public office.
 */
export function DeviceRequestsBoard({ initialRequests }: { initialRequests: RebindRequest[] }) {
  const [requests, setRequests] = useState(initialRequests);
  const [includeDecided, setIncludeDecided] = useState(false);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<string | null>(null);

  const waiting = requests.filter((request) => request.status === "PENDING");

  async function refresh(withDecided: boolean) {
    const response = await fetch(`/api/admin/device-requests?include_decided=${withDecided ? "1" : "0"}`);
    if (!response.ok) return;
    const body = (await response.json()) as { requests?: RebindRequest[] };
    setRequests(body.requests ?? []);
  }

  async function toggleHistory() {
    const next = !includeDecided;
    setIncludeDecided(next);
    await refresh(next);
  }

  async function decide(request: RebindRequest, approve: boolean) {
    setPending(request.id);
    setError(null);
    setOutcome(null);

    try {
      const response = await fetch(`/api/admin/device-requests/${request.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ approve, note: notes[request.id]?.trim() || undefined }),
      });
      const body = (await response.json()) as {
        message?: string;
        approved?: boolean;
        sessions_revoked?: number;
      };

      if (!response.ok) {
        setError(body.message ?? "That decision was refused.");
        // Someone else may have decided it a moment ago. Re-read rather than leave a stale
        // row on screen with buttons that will keep failing.
        await refresh(includeDecided);
        return;
      }

      setOutcome(
        body.approved
          ? `${request.full_name} can now sign in on this device. They will need to sign in again${
              body.sessions_revoked ? ` — ${body.sessions_revoked} session(s) ended` : ""
            }.`
          : `Refused. ${request.full_name} stays on their existing device.`,
      );
      setNotes((current) => ({ ...current, [request.id]: "" }));
      await refresh(includeDecided);
    } catch {
      setError("Could not reach the server.");
    } finally {
      setPending(null);
    }
  }

  return (
    <div className="flex flex-col gap-lg">
      <div className="flex flex-wrap items-center justify-between gap-sm">
        <StatLabel>
          {waiting.length === 0
            ? "Nothing waiting"
            : `${waiting.length} waiting for a decision`}
        </StatLabel>

        <Button type="button" variant="ghost" onClick={toggleHistory}>
          <Icon name={includeDecided ? "visibility_off" : "history"} size={16} />
          {includeDecided ? "Hide decided" : "Show decided"}
        </Button>
      </div>

      <FormError>{error}</FormError>

      {outcome && (
        <p className="flex items-start gap-sm rounded-card border border-hairline bg-surface-raised px-md py-sm text-body-md text-on-surface">
          <Icon name="check_circle" size={18} className="mt-0.5 text-status-present" />
          {outcome}
        </p>
      )}

      {requests.length === 0 ? (
        <EmptyState
          icon="devices"
          title="No device changes to review"
          body="A request appears here when a student signs in with the right PIN from a device their account is not registered on."
        />
      ) : (
        <ul className="flex flex-col gap-md">
          {requests.map((request) => (
            <li key={request.id}>
              <RequestCard
                request={request}
                note={notes[request.id] ?? ""}
                onNote={(value) => setNotes((current) => ({ ...current, [request.id]: value }))}
                busy={pending === request.id}
                onDecide={(approve) => decide(request, approve)}
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const STATUS_TONE: Record<RebindRequest["status"], StatusTone> = {
  PENDING: "paused",
  APPROVED: "counting",
  DENIED: "absent",
  CANCELLED: "idle",
};

const STATUS_LABEL: Record<RebindRequest["status"], string> = {
  PENDING: "Waiting",
  APPROVED: "Approved",
  DENIED: "Refused",
  CANCELLED: "Withdrawn",
};

function RequestCard({
  request,
  note,
  onNote,
  busy,
  onDecide,
}: {
  request: RebindRequest;
  note: string;
  onNote: (value: string) => void;
  busy: boolean;
  onDecide: (approve: boolean) => void;
}) {
  const open = request.status === "PENDING";

  return (
    <Card>
      <CardBody className="flex flex-col gap-md">
        <div className="flex flex-wrap items-start justify-between gap-sm">
          <div className="flex flex-col gap-xs">
            <span className="text-body-lg text-on-surface">{request.full_name}</span>
            <span className="text-body-md text-on-surface-variant">
              <Data>{request.roll_number}</Data>
              {request.class_name ? ` · ${request.class_name}` : ""}
            </span>
          </div>
          <TonePill tone={STATUS_TONE[request.status]} label={STATUS_LABEL[request.status]} />
        </div>

        <dl className="grid gap-sm sm:grid-cols-2">
          <Detail label="Asking to">
            {request.kind === "RELOGIN"
              ? "Sign in again on the same device"
              : "Move to a different device"}
          </Detail>
          <Detail label="Asked at">{formatTimestamp(request.requested_at)}</Detail>
          <Detail label="Device says it is">{describeDevice(request.user_agent)}</Detail>
          <Detail label="Previous device changes">
            {request.previous_devices === 0 ? "None — first move" : `${request.previous_devices}`}
          </Detail>
        </dl>

        {request.previous_devices >= 2 && open && (
          <p className="flex items-start gap-sm rounded-control border border-status-paused/40 bg-status-paused/10 px-md py-sm text-body-md text-status-paused">
            <Icon name="warning" size={16} className="mt-0.5 shrink-0" />
            This account has moved device {request.previous_devices} times already. Repeated
            moves are what a shared account looks like.
          </p>
        )}

        {open ? (
          <>
            <p className="flex items-start gap-sm text-body-md text-on-surface-variant">
              <Icon name="badge" size={16} className="mt-0.5 shrink-0" />
              <span>
                Approving moves this account onto the device that asked. Check the student is
                the person in front of you — nothing on this screen can do that for you.
              </span>
            </p>

            <Input
              value={note}
              onChange={(event) => onNote(event.target.value)}
              placeholder="Note for the record — how you checked, or why not"
              maxLength={400}
              aria-label={`Note about ${request.full_name}'s request`}
            />

            <div className="flex flex-wrap gap-sm">
              <Button type="button" disabled={busy} onClick={() => onDecide(true)}>
                {busy ? "Working…" : "Approve this device"}
              </Button>
              <Button type="button" variant="danger" disabled={busy} onClick={() => onDecide(false)}>
                Refuse
              </Button>
            </div>
          </>
        ) : (
          <p className="text-body-md text-on-surface-variant">
            {STATUS_LABEL[request.status]}
            {request.decided_by ? ` by ${request.decided_by}` : ""}
            {request.decided_at ? ` · ${formatTimestamp(request.decided_at)}` : ""}
            {request.decision_note ? ` · “${request.decision_note}”` : ""}
          </p>
        )}
      </CardBody>
    </Card>
  );
}

function Detail({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-xs">
      <dt className="text-label-caps uppercase text-on-surface-variant">{label}</dt>
      <dd className="text-body-md text-on-surface">{children}</dd>
    </div>
  );
}

/**
 * Turn a user-agent into something a person can compare against the phone in front of them.
 *
 * Deliberately coarse. This is a conversation starter — "does that look like your phone?" —
 * and never evidence: a browser can claim anything here in two clicks of its developer
 * tools. The full string is kept in the title attribute for anyone who wants it.
 */
function describeDevice(userAgent: string | null): React.ReactNode {
  if (!userAgent) return <span className="text-on-surface-variant">Did not say</span>;

  const platform = /iPhone|iPad/i.test(userAgent)
    ? "iPhone or iPad"
    : /Android/i.test(userAgent)
      ? "Android"
      : /Windows/i.test(userAgent)
        ? "Windows"
        : /Macintosh|Mac OS/i.test(userAgent)
          ? "Mac"
          : /Linux/i.test(userAgent)
            ? "Linux"
            : "Unrecognised";

  const browser = /Edg\//i.test(userAgent)
    ? "Edge"
    : /OPR\/|Opera/i.test(userAgent)
      ? "Opera"
      : /Firefox\//i.test(userAgent)
        ? "Firefox"
        : /Chrome\//i.test(userAgent)
          ? "Chrome"
          : /Safari\//i.test(userAgent)
            ? "Safari"
            : "Unrecognised browser";

  return (
    <span title={userAgent} className="cursor-help">
      {platform} · {browser}
    </span>
  );
}
