"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useMemo, useState, type FormEvent } from "react";

import { Button, Field, FormError, Input } from "@/components/ui";
import { resolveDeviceId } from "@/lib/auth/device-id";
import { detectIdentifierKind } from "@/lib/auth/identifier";
import { validatePassword, validatePin, FACULTY_PASSWORD_MIN } from "@/lib/auth/policy";

/**
 * First login, or a forced reset.
 *
 * The rules are checked here for a fast, specific reply — and again on the server, which
 * is where they are actually enforced. If these two ever disagree, the server wins.
 */
export function SetSecretForm() {
  const router = useRouter();
  const params = useSearchParams();
  const identifier = params.get("identifier") ?? "";
  const isStaff = detectIdentifierKind(identifier) === "email";

  const [currentSecret, setCurrentSecret] = useState("");
  const [newSecret, setNewSecret] = useState("");
  const [confirmSecret, setConfirmSecret] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const localCheck = useMemo(() => {
    if (newSecret === "") return null;
    // The roll-number containment rule needs the roll number, which we have here from the
    // identifier the person just typed. The server re-checks against the stored row.
    return isStaff
      ? validatePassword(newSecret, FACULTY_PASSWORD_MIN)
      : validatePin(newSecret, identifier);
  }, [newSecret, isStaff, identifier]);

  const mismatch = confirmSecret !== "" && confirmSecret !== newSecret;
  const canSubmit =
    !busy && currentSecret !== "" && newSecret !== "" && !mismatch && (localCheck?.ok ?? false);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);

    try {
      const response = await fetch("/api/auth/set-secret", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          identifier,
          current_secret: currentSecret,
          new_secret: newSecret,
          device_id: await resolveDeviceId(),
        }),
      });
      const payload = (await response.json()) as { status?: string; landing_route?: string; message?: string };

      switch (payload.status) {
        case "OK":
          router.replace(payload.landing_route ?? "/");
          router.refresh();
          return;
        case "ENROL_2FA_REQUIRED":
          router.replace("/login/two-factor?enrol=1");
          return;
        case "TWO_FACTOR_REQUIRED":
          router.replace("/login/two-factor");
          return;
        case "DEVICE_NOT_BOUND":
        case "DEVICE_UNIDENTIFIED":
          // The PIN was right; the device was not recognised. That needs a screen, not a
          // red line under a form — the student has to be told what happened, that their
          // credentials were fine, and who can actually unblock them.
          //
          // WHICH of the two states it is does not travel in this URL. The server left an
          // httpOnly note when it refused, and /login/device reads that.
          router.replace("/login/device");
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

  const noun = isStaff ? "password" : "PIN";

  return (
    <form className="flex flex-col gap-lg" onSubmit={onSubmit} noValidate>
      <Field label={`Current ${noun}`} htmlFor="current">
        <Input
          id="current"
          type="password"
          value={currentSecret}
          onChange={(event) => setCurrentSecret(event.target.value)}
          autoComplete="current-password"
          inputMode={isStaff ? "text" : "numeric"}
          required
          className="font-mono tnum tracking-widest"
        />
      </Field>

      <Field
        label={`New ${noun}`}
        htmlFor="new"
        hint={
          isStaff
            ? `At least ${FACULTY_PASSWORD_MIN} characters, and not a password everyone tries.`
            : "4 to 6 digits. Not a repeated digit, not a run like 1234, and not part of your roll number."
        }
      >
        <Input
          id="new"
          type="password"
          value={newSecret}
          onChange={(event) => setNewSecret(event.target.value)}
          autoComplete="new-password"
          inputMode={isStaff ? "text" : "numeric"}
          maxLength={isStaff ? 200 : 6}
          required
          className="font-mono tnum tracking-widest"
        />
      </Field>

      <Field label={`Confirm new ${noun}`} htmlFor="confirm">
        <Input
          id="confirm"
          type="password"
          value={confirmSecret}
          onChange={(event) => setConfirmSecret(event.target.value)}
          autoComplete="new-password"
          inputMode={isStaff ? "text" : "numeric"}
          maxLength={isStaff ? 200 : 6}
          required
          className="font-mono tnum tracking-widest"
        />
      </Field>

      <FormError>
        {error ?? (mismatch ? `Those two ${noun}s do not match.` : localCheck && !localCheck.ok ? localCheck.message : null)}
      </FormError>

      <Button type="submit" disabled={!canSubmit}>
        {busy ? "Saving…" : `Set ${noun}`}
      </Button>
    </form>
  );
}
