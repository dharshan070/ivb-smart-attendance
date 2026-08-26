"use client";

import { useState, type FormEvent } from "react";

import { Button, Card, CardBody, CardHeader, Data, Field, FormError, Icon, Input, Select } from "@/components/ui";
import { TonePill } from "@/components/ui/progress";
import type { StaffAccountRow } from "@/lib/supabase/rpc";
import { formatTimestamp } from "@/lib/time";

interface Draft {
  id: string | null;
  full_name: string;
  email: string;
  staff_code: string;
  department: string;
  base_role: "faculty" | "admin";
  status: "active" | "inactive";
}

const EMPTY: Draft = {
  id: null,
  full_name: "",
  email: "",
  staff_code: "",
  department: "",
  base_role: "faculty",
  status: "active",
};

interface Issued {
  name: string;
  email: string;
  password: string;
  cleared2fa: boolean;
  willRequire2fa: boolean;
}

export function StaffBoard({
  initial,
  activeAdmins,
}: {
  initial: StaffAccountRow[];
  activeAdmins: number;
}) {
  const [staff, setStaff] = useState(initial);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [issued, setIssued] = useState<Issued | null>(null);
  const [confirmingReset, setConfirmingReset] = useState<StaffAccountRow | null>(null);

  async function refresh() {
    const response = await fetch("/api/admin/staff");
    if (response.ok) {
      const body = (await response.json()) as { staff?: StaffAccountRow[] };
      setStaff(body.staff ?? []);
    }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!draft) return;

    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/admin/staff", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(draft),
      });
      const body = (await response.json()) as { message?: string };

      if (!response.ok) {
        setError(body.message ?? "That could not be saved.");
        return;
      }
      setDraft(null);
      await refresh();
    } catch {
      setError("Could not reach the server.");
    } finally {
      setBusy(false);
    }
  }

  async function resetSecret(person: StaffAccountRow, clear2fa: boolean) {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/admin/staff/${person.id}/reset-secret`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clear_2fa: clear2fa }),
      });
      const body = (await response.json()) as {
        temporary_password?: string;
        cleared_2fa?: boolean;
        will_require_2fa_enrolment?: boolean;
        message?: string;
      };

      if (!response.ok || !body.temporary_password) {
        setError(body.message ?? "That reset was refused.");
        return;
      }

      setIssued({
        name: person.full_name,
        email: person.email,
        password: body.temporary_password,
        cleared2fa: body.cleared_2fa ?? false,
        willRequire2fa: body.will_require_2fa_enrolment ?? false,
      });
      setConfirmingReset(null);
      await refresh();
    } catch {
      setError("Could not reach the server.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-lg">
      {activeAdmins <= 1 && (
        <Card className="border-status-paused/40">
          <CardBody className="flex items-start gap-sm">
            <Icon name="warning" size={18} className="mt-0.5 shrink-0 text-status-paused" />
            <p className="text-body-md text-on-surface">
              There is only <strong>one</strong> active administrator. If that account is lost,
              nobody can grant permissions or reset anyone&apos;s access — there is deliberately no
              &quot;become admin&quot; route to rescue it with. Promote a second one.
            </p>
          </CardBody>
        </Card>
      )}

      {/* ---- An issued credential, shown once ---- */}
      {issued && (
        <Card className="border-primary/40">
          <CardBody className="flex flex-col gap-md">
            <h2 className="text-headline-sm font-geist text-on-surface">
              Temporary password for {issued.name}
            </h2>
            <Data className="w-fit rounded-control border border-hairline bg-background px-md py-sm text-headline-sm text-primary">
              {issued.password}
            </Data>
            <Data className="text-body-md text-on-surface-variant">{issued.email}</Data>

            <p className="flex items-start gap-sm text-body-md text-status-paused">
              <Icon name="warning" size={16} className="mt-0.5 shrink-0" />
              <span>
                Shown once. It is stored only as a hash and is not in the audit log. They must
                replace it the first time they sign in.
              </span>
            </p>

            {issued.cleared2fa && issued.willRequire2fa && (
              <p className="flex items-start gap-sm text-body-md text-on-surface-variant">
                <Icon name="info" size={16} className="mt-0.5 shrink-0" />
                <span>
                  Their authenticator was cleared, so they will be taken through enrolment again
                  and given fresh recovery codes before they can reach the dashboard.
                </span>
              </p>
            )}

            <Button variant="ghost" onClick={() => setIssued(null)}>
              I have passed it on
            </Button>
          </CardBody>
        </Card>
      )}

      {/* ---- Reset confirmation ---- */}
      {confirmingReset && (
        <Card className="border-status-paused/40">
          <CardBody className="flex flex-col gap-md">
            <h2 className="text-headline-sm font-geist text-on-surface">
              Reset access for {confirmingReset.full_name}?
            </h2>
            <p className="text-body-md text-on-surface-variant">
              This issues a new temporary password and signs the change into the audit log. They
              will have to choose their own password on their next sign-in.
            </p>

            <div className="flex flex-wrap gap-md">
              <Button onClick={() => void resetSecret(confirmingReset, false)} disabled={busy}>
                Reset password
              </Button>

              {confirmingReset.totp_enrolled && (
                <Button
                  variant="danger"
                  onClick={() => void resetSecret(confirmingReset, true)}
                  disabled={busy}
                >
                  Reset password and clear 2FA
                </Button>
              )}

              <Button variant="ghost" onClick={() => setConfirmingReset(null)}>
                Cancel
              </Button>
            </div>

            {confirmingReset.totp_enrolled && (
              <p className="text-body-md text-on-surface-variant">
                Clearing two-factor is how a locked-out administrator gets back in — by another
                administrator doing it, on the record. There is no self-service bypass.
              </p>
            )}
          </CardBody>
        </Card>
      )}

      {/* ---- Add / edit ---- */}
      {draft ? (
        <Card>
          <CardHeader>
            <span className="text-body-md text-on-surface">
              {draft.id ? "Edit staff member" : "Add staff member"}
            </span>
          </CardHeader>
          <CardBody>
            <form className="flex flex-col gap-lg" onSubmit={save} noValidate>
              <div className="grid gap-lg sm:grid-cols-2">
                <Field label="Full name" htmlFor="s-name">
                  <Input
                    id="s-name"
                    value={draft.full_name}
                    onChange={(e) => setDraft({ ...draft, full_name: e.target.value })}
                    required
                  />
                </Field>
                <Field label="College email" htmlFor="s-email" hint="This is how they sign in.">
                  <Input
                    id="s-email"
                    type="email"
                    value={draft.email}
                    onChange={(e) => setDraft({ ...draft, email: e.target.value })}
                    autoCapitalize="none"
                    required
                  />
                </Field>
                <Field label="Staff code" htmlFor="s-code">
                  <Input
                    id="s-code"
                    value={draft.staff_code}
                    onChange={(e) => setDraft({ ...draft, staff_code: e.target.value })}
                    className="font-mono tnum"
                  />
                </Field>
                <Field label="Department" htmlFor="s-dept">
                  <Input
                    id="s-dept"
                    value={draft.department}
                    onChange={(e) => setDraft({ ...draft, department: e.target.value })}
                  />
                </Field>
                <Field
                  label="Role"
                  htmlFor="s-role"
                  hint="An administrator holds every permission and must use two-factor."
                >
                  <Select
                    id="s-role"
                    value={draft.base_role}
                    onChange={(e) => setDraft({ ...draft, base_role: e.target.value as Draft["base_role"] })}
                  >
                    <option value="faculty">Faculty</option>
                    <option value="admin">Administrator</option>
                  </Select>
                </Field>
                <Field label="Status" htmlFor="s-status">
                  <Select
                    id="s-status"
                    value={draft.status}
                    onChange={(e) => setDraft({ ...draft, status: e.target.value as Draft["status"] })}
                  >
                    <option value="active">Active</option>
                    <option value="inactive">Inactive</option>
                  </Select>
                </Field>
              </div>

              <FormError>{error}</FormError>

              <div className="flex gap-md">
                <Button type="submit" disabled={busy}>
                  {busy ? "Saving…" : "Save"}
                </Button>
                <Button type="button" variant="ghost" onClick={() => setDraft(null)}>
                  Cancel
                </Button>
              </div>

              {!draft.id && (
                <p className="flex items-start gap-sm text-body-md text-on-surface-variant">
                  <Icon name="info" size={16} className="mt-0.5 shrink-0" />
                  <span>
                    They cannot sign in until you issue them a password from the list below.
                  </span>
                </p>
              )}
            </form>
          </CardBody>
        </Card>
      ) : (
        <div className="flex items-center gap-md">
          <Button onClick={() => setDraft(EMPTY)}>
            <Icon name="person_add" size={16} />
            Add staff member
          </Button>
        </div>
      )}

      {!draft && error && <FormError>{error}</FormError>}

      {/* ---- List ---- */}
      <Card>
        <CardHeader>
          <span className="text-body-md text-on-surface">Staff</span>
          <Data className="text-label-caps uppercase text-on-surface-variant">
            {staff.length} · {activeAdmins} admin{activeAdmins === 1 ? "" : "s"}
          </Data>
        </CardHeader>
        <CardBody className="p-0">
          <ul>
            {staff.map((person) => (
              <li
                key={person.id}
                className="flex flex-wrap items-center justify-between gap-md border-b border-hairline px-md py-sm last:border-b-0"
              >
                <div className="flex min-w-0 flex-col gap-xs">
                  <span className="flex flex-wrap items-center gap-sm">
                    <span className="truncate text-body-md text-on-surface">{person.full_name}</span>
                    {person.base_role === "admin" && <TonePill tone="counting" label="Admin" />}
                    {person.status !== "active" && <TonePill tone="idle" label="Inactive" />}
                    {person.is_self && (
                      <span className="text-label-caps uppercase text-on-surface-variant">you</span>
                    )}
                    {!person.has_credential ? (
                      <TonePill tone="absent" label="No password" />
                    ) : person.must_reset ? (
                      <TonePill tone="paused" label="Must change password" />
                    ) : null}
                    {person.base_role === "admin" && !person.totp_enrolled && (
                      <TonePill tone="paused" label="2FA not enrolled" />
                    )}
                  </span>
                  <Data className="truncate text-label-caps text-on-surface-variant">
                    {person.email}
                    {person.staff_code ? ` · ${person.staff_code}` : ""}
                    {person.granted.length > 0 ? ` · ${person.granted.length} delegated` : ""}
                    {person.last_login_at
                      ? ` · last signed in ${formatTimestamp(person.last_login_at)}`
                      : " · never signed in"}
                  </Data>
                </div>

                <div className="flex shrink-0 items-center gap-sm">
                  <button
                    type="button"
                    onClick={() =>
                      setDraft({
                        id: person.id,
                        full_name: person.full_name,
                        email: person.email,
                        staff_code: person.staff_code ?? "",
                        department: person.department ?? "",
                        base_role: person.base_role === "admin" ? "admin" : "faculty",
                        status: person.status === "active" ? "active" : "inactive",
                      })
                    }
                    className="rounded-control border border-hairline px-md py-sm text-label-caps uppercase text-on-surface transition-colors hover:bg-surface-raised"
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setConfirmingReset(person)}
                    className="rounded-control border border-hairline px-md py-sm text-label-caps uppercase text-on-surface-variant transition-colors hover:bg-surface-raised hover:text-on-surface"
                  >
                    {person.has_credential ? "Reset access" : "Issue password"}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </CardBody>
      </Card>
    </div>
  );
}
