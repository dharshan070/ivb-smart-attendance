"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";

import { Button, Field, FormError, Icon, Input } from "@/components/ui";
import { browserDeviceId } from "@/lib/auth/device-id";
import { secretLabelFor } from "@/lib/auth/identifier";

/**
 * The one login form, for students, faculty and administrators alike.
 *
 * There are no Student / Faculty / Admin tabs and there is nothing on this page that
 * hints admin accounts exist. The person never declares a role; the server works out who
 * they are from the credentials and says where they land.
 */
export function LoginForm() {
  const router = useRouter();
  const [identifier, setIdentifier] = useState("");
  const [secret, setSecret] = useState("");
  const [reveal, setReveal] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // The label swaps on the SHAPE of what has been typed — no lookup, no request — so it
  // cannot leak whether an account exists.
  const secretLabel = secretLabelFor(identifier);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);

    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // The device id is read at submit time, not at render, so a browser that only
        // grants storage after a consent prompt still gets a real id here.
        body: JSON.stringify({ identifier, secret, device_id: browserDeviceId() }),
      });
      const payload = (await response.json()) as { status?: string; landing_route?: string; message?: string };

      switch (payload.status) {
        case "OK":
          // The SERVER chose this route. The client obeys it; it never picks its own.
          router.replace(payload.landing_route ?? "/");
          router.refresh();
          return;
        case "SET_SECRET_REQUIRED":
          router.replace(`/login/set-secret?identifier=${encodeURIComponent(identifier)}`);
          return;
        case "ENROL_2FA_REQUIRED":
          router.replace("/login/two-factor?enrol=1");
          return;
        case "TWO_FACTOR_REQUIRED":
          router.replace("/login/two-factor");
          return;
        case "DEVICE_NOT_BOUND":
        case "DEVICE_UNIDENTIFIED":
          // The PIN was right; the device was not recognised. Saying so is the whole
          // point — "Invalid credentials" here would send the student to the office to
          // have a PIN reset that was never the problem.
          //
          // The dedicated screen showing the pending request is not built yet; until it
          // is, the server's message is shown here in full rather than summarised.
          setError(payload.message ?? "This device is not recognised. Ask staff to approve it.");
          return;
        default:
          setError(payload.message ?? "Invalid credentials.");
      }
    } catch {
      setError("Could not reach the server. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="flex flex-col gap-lg" onSubmit={onSubmit} noValidate>
      <Field label="Roll Number or Email" htmlFor="identifier">
        <Input
          id="identifier"
          name="identifier"
          value={identifier}
          onChange={(event) => setIdentifier(event.target.value)}
          placeholder="21CS047 or name@college.edu"
          autoComplete="username"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          required
          className="font-mono tnum"
        />
      </Field>

      <Field label={secretLabel} htmlFor="secret">
        <div className="relative">
          <Input
            id="secret"
            name="secret"
            type={reveal ? "text" : "password"}
            value={secret}
            onChange={(event) => setSecret(event.target.value)}
            placeholder="••••••••"
            autoComplete="current-password"
            // A numeric keypad for a roll number holder, a full keyboard for staff.
            inputMode={secretLabel === "PIN" ? "numeric" : "text"}
            required
            className="pr-12 font-mono tnum tracking-widest"
          />
          <button
            type="button"
            onClick={() => setReveal((value) => !value)}
            className="absolute right-0 top-0 flex h-full items-center px-md text-on-surface-variant transition-colors hover:text-primary"
            aria-label={reveal ? "Hide" : "Show"}
          >
            <Icon name={reveal ? "visibility_off" : "visibility"} size={20} filled={reveal} />
          </button>
        </div>
      </Field>

      <FormError>{error}</FormError>

      <Button type="submit" disabled={busy || identifier === "" || secret === ""}>
        {busy ? "Checking…" : "Continue"}
      </Button>

      <p className="text-center text-body-md text-on-surface-variant">
        Trouble signing in? Ask the department office to reset your{" "}
        {secretLabel === "Password" ? "password" : "PIN"}.
      </p>
    </form>
  );
}
