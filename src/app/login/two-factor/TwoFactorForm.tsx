"use client";

/* eslint-disable @next/next/no-img-element */

import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";

import { Button, Card, CardBody, CardHeader, Data, Field, FormError, Icon, Input } from "@/components/ui";

interface Enrolment {
  provisioning_uri: string;
  secret: string;
  qr_data_url: string;
  recovery_codes: string[];
}

/**
 * Mandatory second factor for administrators.
 *
 * This account can export every student's attendance and reset every PIN. It is the one
 * worth stealing, so a password alone does not open it. There is no "skip" here and no
 * self-service bypass — a locked-out admin is reset by another admin, and that reset is
 * written to the audit log.
 */
export function TwoFactorForm() {
  const router = useRouter();
  const params = useSearchParams();
  const needsEnrolment = params.get("enrol") === "1";

  const [enrolment, setEnrolment] = useState<Enrolment | null>(null);
  const [codesSaved, setCodesSaved] = useState(false);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  /**
   * Fetch the enrolment as soon as we know one is needed.
   *
   * Nothing sets state synchronously in here: every setState sits after an await, so this
   * effect subscribes to an external system rather than kicking off a cascading render.
   * Clearing `enrolment` (the "show the QR again" button) re-runs it.
   */
  useEffect(() => {
    if (!needsEnrolment || enrolment) return;

    let active = true;

    void (async () => {
      try {
        const response = await fetch("/api/auth/2fa/enrol", { method: "POST" });
        const payload = (await response.json()) as Partial<Enrolment> & { message?: string };
        if (!active) return;

        if (!response.ok || !payload.qr_data_url) {
          setError(payload.message ?? "Could not start enrolment.");
          return;
        }
        setEnrolment(payload as Enrolment);
      } catch {
        if (active) setError("Could not reach the server.");
      }
    })();

    return () => {
      active = false;
    };
  }, [needsEnrolment, enrolment]);

  async function onVerify(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);

    try {
      const response = await fetch("/api/auth/2fa/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code }),
      });
      const payload = (await response.json()) as { status?: string; landing_route?: string; message?: string };

      if (payload.status === "OK") {
        router.replace(payload.landing_route ?? "/admin");
        router.refresh();
        return;
      }
      setError(payload.message ?? "That code is not valid.");
      setCode("");
    } catch {
      setError("Could not reach the server.");
    } finally {
      setBusy(false);
    }
  }

  /* ---- Enrolment: show the secret and the recovery codes exactly once ---- */
  if (needsEnrolment && enrolment && !codesSaved) {
    return (
      <div className="flex flex-col gap-lg">
        <Card>
          <CardHeader>
            <span className="text-body-md text-on-surface">1 · Scan with your authenticator</span>
          </CardHeader>
          <CardBody className="flex flex-col items-center gap-md">
            <img
              src={enrolment.qr_data_url}
              alt="QR code for your authenticator app"
              width={200}
              height={200}
              className="rounded-control border border-hairline"
            />
            <div className="flex w-full flex-col gap-xs">
              <span className="text-label-caps uppercase text-on-surface-variant">Or type this key</span>
              <Data className="break-all rounded-control border border-hairline bg-background px-md py-sm text-body-md text-on-surface">
                {enrolment.secret}
              </Data>
            </div>
          </CardBody>
        </Card>

        <Card>
          <CardHeader>
            <span className="text-body-md text-on-surface">2 · Save your recovery codes</span>
          </CardHeader>
          <CardBody className="flex flex-col gap-md">
            <p className="flex items-start gap-sm text-body-md text-status-paused">
              <Icon name="warning" size={16} className="mt-0.5 shrink-0" />
              <span>
                Shown once, now. Each works a single time. Without them, a lost phone means
                another administrator has to reset your access.
              </span>
            </p>
            <ul className="grid grid-cols-2 gap-sm">
              {enrolment.recovery_codes.map((recoveryCode) => (
                <li key={recoveryCode}>
                  <Data className="block rounded-sm border border-hairline bg-background px-sm py-xs text-body-md text-on-surface">
                    {recoveryCode}
                  </Data>
                </li>
              ))}
            </ul>
            <Button
              type="button"
              variant="ghost"
              onClick={() => navigator.clipboard?.writeText(enrolment.recovery_codes.join("\n"))}
            >
              <Icon name="content_copy" size={16} />
              Copy all
            </Button>
          </CardBody>
        </Card>

        <FormError>{error}</FormError>

        <Button type="button" onClick={() => setCodesSaved(true)}>
          I have saved them
        </Button>
      </div>
    );
  }

  /* ---- Code entry ------------------------------------------------------- */
  return (
    <form className="flex flex-col gap-lg" onSubmit={onVerify} noValidate>
      <Field
        label="Authentication code"
        htmlFor="code"
        hint="Six digits from your authenticator app, or one of your recovery codes."
      >
        <Input
          id="code"
          value={code}
          onChange={(event) => setCode(event.target.value)}
          inputMode="numeric"
          autoComplete="one-time-code"
          autoFocus
          placeholder="000000"
          maxLength={20}
          required
          className="text-center font-mono tnum text-headline-sm tracking-[0.4em]"
        />
      </Field>

      <FormError>{error}</FormError>

      <Button type="submit" disabled={busy || code.trim().length < 6}>
        {busy ? "Checking…" : "Verify"}
      </Button>

      {needsEnrolment && (
        <button
          type="button"
          className="text-body-md text-on-surface-variant underline-offset-4 hover:text-primary hover:underline"
          onClick={() => {
            // Clearing this re-runs the effect above, which now RESUMES the pending
            // enrolment and returns the same secret. The previous comment here claimed
            // issuing a fresh secret was safe "because enrolment is not complete" — it was
            // not: it invalidated the QR the admin had already scanned, and every correct
            // code from their phone was then rejected.
            setEnrolment(null);
            setCodesSaved(false);
          }}
        >
          Show the QR code again
        </button>
      )}
    </form>
  );
}
