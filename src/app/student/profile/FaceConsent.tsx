"use client";

import { useState } from "react";

import { CameraCapture, type CapturedFrames } from "@/components/face/CameraCapture";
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
  const [registering, setRegistering] = useState(false);
  const [registerError, setRegisterError] = useState<string | null>(null);
  const [showCamera, setShowCamera] = useState(false);

  /**
   * Send the frames and forget them.
   *
   * They exist as two strings in this function's scope and nowhere else — no state, no
   * ref, no storage — so the only copy that outlives the request is the template the
   * server derives, which is not a photograph.
   */
  async function register(frames: CapturedFrames) {
    setRegistering(true);
    setRegisterError(null);
    setMessage(null);

    try {
      const response = await fetch("/api/face/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ images: frames.images }),
      });
      const body = (await response.json()) as { message?: string; model_version?: string };

      if (!response.ok) {
        setRegisterError(body.message ?? "That did not work. Try again.");
        return;
      }

      setState((current) => ({ ...current, has_template: true }));
      setShowCamera(false);
      setMessage("Your face is registered.");
    } catch {
      setRegisterError("Could not reach the server.");
    } finally {
      setRegistering(false);
    }
  }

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
          ) : !state.granted ? (
            /* Consent gates the camera, not just the storage. Turning a lens on a student
               who has not agreed is the thing consent exists to prevent. */
            <p className="flex items-start gap-sm text-body-md text-on-surface-variant">
              <Icon name="lock" size={16} className="mt-0.5 shrink-0 text-outline" />
              Consent first, and registration opens up here.
            </p>
          ) : (
            <div className="flex flex-col gap-md">
              {state.has_template ? (
                <p className="flex items-start gap-sm text-body-md text-on-surface-variant">
                  <Icon name="check_circle" size={16} className="mt-0.5 shrink-0 text-primary" />
                  Your face is registered. Register again from here if it stops recognising you —
                  the previous one is taken out of use, not overwritten.
                </p>
              ) : (
                <p className="flex items-start gap-sm text-body-md text-status-paused">
                  <Icon name="info" size={16} className="mt-0.5 shrink-0" />
                  Your face is not registered yet. Lectures that require a face check will not
                  count your time until it is.
                </p>
              )}

              {registerError && (
                <p role="alert" className="flex items-start gap-sm text-body-md text-error">
                  <Icon name="error" size={16} className="mt-0.5 shrink-0" />
                  {registerError}
                </p>
              )}

              {showCamera ? (
                <CameraCapture
                  actionLabel={state.has_template ? "Register again" : "Register my face"}
                  busy={registering}
                  onCapture={register}
                  helpText="Two photos, about a second and a half apart. Look straight at the camera for the first, then turn your head a little for the second — a pair of identical pictures is what a photograph held up to the lens looks like."
                />
              ) : (
                <Button variant={state.has_template ? "ghost" : "primary"} onClick={() => setShowCamera(true)}>
                  <Icon name="photo_camera" size={16} />
                  {state.has_template ? "Register again" : "Register my face"}
                </Button>
              )}
            </div>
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
