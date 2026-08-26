"use client";

import { useState } from "react";

import { Button, Card, CardBody, CardHeader, Data, Icon, cx } from "@/components/ui";
import { formatTimestamp } from "@/lib/time";

export interface FaceConsentState {
  granted: boolean;
  policy_version: string | null;
  recorded_at: string | null;
  has_template: boolean;
  face_enabled: boolean;
  provider: string;
}

/**
 * Facial verification: consent, and registration.
 *
 * The consent copy is written to be understood, not to be clicked past. It says what is
 * stored, what is not, what withdrawal actually does, and that withdrawal is available at
 * any time — because biometric data cannot be reissued the way a PIN can, and a student
 * agreeing to it should know precisely what they are agreeing to.
 *
 * Registration is disabled while no provider is connected. It is disabled and LABELLED, not
 * hidden and not faked.
 */
export function FaceConsent({ initial }: { initial: FaceConsentState }) {
  const [state, setState] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [confirmingWithdraw, setConfirmingWithdraw] = useState(false);

  async function setConsent(granted: boolean) {
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch("/api/face/consent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ granted }),
      });
      const body = (await response.json()) as { granted?: boolean; templates_deactivated?: number; message?: string };

      if (!response.ok) {
        setMessage(body.message ?? "That could not be saved.");
        return;
      }

      setState((current) => ({
        ...current,
        granted: body.granted ?? granted,
        has_template: granted ? current.has_template : false,
        recorded_at: new Date().toISOString(),
      }));
      setConfirmingWithdraw(false);
      setMessage(
        granted
          ? "Consent recorded."
          : (body.templates_deactivated ?? 0) > 0
            ? "Consent withdrawn, and your registered face has been taken out of use."
            : "Consent withdrawn.",
      );
    } catch {
      setMessage("Could not reach the server.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <span className="text-body-md text-on-surface">Facial verification</span>
        <span
          className={cx(
            "text-label-caps uppercase",
            state.granted ? "text-primary" : "text-on-surface-variant",
          )}
        >
          {state.granted ? "Consented" : "Not consented"}
        </span>
      </CardHeader>

      <CardBody className="flex flex-col gap-md">
        <p className="text-body-md text-on-surface-variant">
          Some guest lectures ask for a face check when you join, when you come back after an
          interruption, and when you leave. It is the only check that can tell that the person
          earning the attendance is you — being on the college Wi-Fi cannot, because everyone on
          campus shares one address.
        </p>

        <ul className="flex flex-col gap-sm border-y border-hairline py-md">
          <Point icon="fingerprint">
            What is stored is a mathematical template, not a photograph. Your photos are used for
            the comparison and then discarded.
          </Point>
          <Point icon="visibility_off">
            Nobody can browse your face. The template is readable only by the server, and it is
            never shown on any screen.
          </Point>
          <Point icon="undo">
            You can withdraw consent at any time. Withdrawing takes your registered face out of use
            immediately — it is not just a flag.
          </Point>
          <Point icon="history">
            Consent and withdrawal are both recorded with the date, so it stays clear what you had
            agreed to at the time any attendance was taken.
          </Point>
        </ul>

        {state.recorded_at && (
          <Data className="text-label-caps text-on-surface-variant">
            Last updated {formatTimestamp(state.recorded_at)}
            {state.policy_version ? ` · ${state.policy_version}` : ""}
          </Data>
        )}

        {message && <p className="text-body-md text-primary">{message}</p>}

        {/* ---- Consent ---- */}
        {!state.granted ? (
          <Button onClick={() => void setConsent(true)} disabled={busy}>
            {busy ? "Saving…" : "I consent to facial verification"}
          </Button>
        ) : confirmingWithdraw ? (
          <div className="flex flex-col gap-md rounded-control border border-status-paused/40 p-md">
            <p className="text-body-md text-on-surface">
              Withdrawing takes your registered face out of use straight away. Any lecture that
              requires a face check will stop counting your time until you consent and register
              again — attendance you have already earned is not affected.
            </p>
            <div className="flex gap-md">
              <Button variant="danger" onClick={() => void setConsent(false)} disabled={busy}>
                {busy ? "Withdrawing…" : "Withdraw consent"}
              </Button>
              <Button variant="ghost" onClick={() => setConfirmingWithdraw(false)}>
                Keep it
              </Button>
            </div>
          </div>
        ) : (
          <Button variant="ghost" onClick={() => setConfirmingWithdraw(true)} disabled={busy}>
            Withdraw consent
          </Button>
        )}

        {/* ---- Registration ---- */}
        <div className="border-t border-hairline pt-md">
          {!state.face_enabled ? (
            /* Rule 9: disabled and labelled, never a control that quietly does nothing. */
            <div className="flex items-start gap-sm rounded-control border border-dashed border-hairline px-md py-sm">
              <Icon name="lock" size={18} className="mt-0.5 text-outline" />
              <div className="flex flex-col gap-xs">
                <span className="text-label-caps uppercase text-outline">
                  Face registration · Not available
                </span>
                <span className="text-body-md text-on-surface-variant">
                  No verification provider is connected yet, so there is nothing to register
                  against. Consent is still worth recording now — registration becomes available
                  the moment one is connected.
                </span>
              </div>
            </div>
          ) : state.has_template ? (
            <p className="flex items-start gap-sm text-body-md text-on-surface-variant">
              <Icon name="check_circle" size={16} className="mt-0.5 shrink-0 text-primary" />
              Your face is registered. Re-register from here if it stops recognising you.
            </p>
          ) : (
            <p className="flex items-start gap-sm text-body-md text-status-paused">
              <Icon name="info" size={16} className="mt-0.5 shrink-0" />
              Your face is not registered yet. Lectures that require a face check will not count
              your time until it is.
            </p>
          )}
        </div>
      </CardBody>
    </Card>
  );
}

function Point({ icon, children }: { icon: string; children: React.ReactNode }) {
  return (
    <li className="flex items-start gap-sm text-body-md text-on-surface-variant">
      <Icon name={icon} size={16} className="mt-0.5 shrink-0 text-on-surface" />
      <span>{children}</span>
    </li>
  );
}
