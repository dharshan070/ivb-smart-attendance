"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";

import { Button, Card, CardBody, CardHeader, Data, Field, FormError, Icon, Input, Select, cx } from "@/components/ui";
import { TonePill } from "@/components/ui/progress";
import type { StudentRow } from "@/lib/supabase/rpc";
import { formatTimestamp } from "@/lib/time";

interface Draft {
  id: string | null;
  roll_number: string;
  full_name: string;
  department: string;
  class_name: string;
  email: string;
  status: "active" | "inactive";
}

const EMPTY: Draft = {
  id: null,
  roll_number: "",
  full_name: "",
  department: "",
  class_name: "",
  email: "",
  status: "active",
};

export function StudentsBoard({
  initial,
  mayResetPin,
}: {
  initial: StudentRow[];
  mayResetPin: boolean;
}) {
  const [students, setStudents] = useState(initial);
  const [search, setSearch] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [issued, setIssued] = useState<{ name: string; roll: string; pin: string } | null>(null);

  const refresh = useCallback(async (needle: string) => {
    const response = await fetch(`/api/admin/students?search=${encodeURIComponent(needle)}`);
    if (response.ok) {
      const body = (await response.json()) as { students?: StudentRow[] };
      setStudents(body.students ?? []);
    }
  }, []);

  // Debounced so a search does not fire a request per keystroke across a roll of 3,000.
  useEffect(() => {
    const timer = setTimeout(() => void refresh(search), 250);
    return () => clearTimeout(timer);
  }, [search, refresh]);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!draft) return;

    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/admin/students", {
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
      await refresh(search);
    } catch {
      setError("Could not reach the server.");
    } finally {
      setBusy(false);
    }
  }

  async function resetPin(student: StudentRow) {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/admin/students/${student.id}/reset-pin`, { method: "POST" });
      const body = (await response.json()) as { pin?: string; message?: string };

      if (!response.ok || !body.pin) {
        setError(body.message ?? "That reset was refused.");
        return;
      }
      setIssued({ name: student.full_name, roll: student.roll_number, pin: body.pin });
      await refresh(search);
    } catch {
      setError("Could not reach the server.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-lg">
      {/* ---- A newly issued PIN, shown exactly once ---- */}
      {issued && (
        <Card className="border-primary/40">
          <CardBody className="flex flex-col gap-md">
            <h2 className="text-headline-sm font-geist text-on-surface">
              New PIN for {issued.name}
            </h2>
            <div className="flex flex-wrap items-center gap-md">
              <Data className="rounded-control border border-hairline bg-background px-md py-sm text-headline-md tracking-[0.3em] text-primary">
                {issued.pin}
              </Data>
              <Data className="text-body-md text-on-surface-variant">{issued.roll}</Data>
            </div>
            <p className="flex items-start gap-sm text-body-md text-status-paused">
              <Icon name="warning" size={16} className="mt-0.5 shrink-0" />
              <span>
                Shown once, now. It is stored only as a hash and is not in the audit log, so
                nobody — including you — can look it up again. Give it to {issued.name.split(" ")[0]}{" "}
                directly, and they must change it the first time they sign in.
              </span>
            </p>
            <Button variant="ghost" onClick={() => setIssued(null)}>
              I have passed it on
            </Button>
          </CardBody>
        </Card>
      )}

      {/* ---- Add / edit ---- */}
      {draft ? (
        <Card>
          <CardHeader>
            <span className="text-body-md text-on-surface">
              {draft.id ? "Edit student" : "Add student"}
            </span>
          </CardHeader>
          <CardBody>
            <form className="flex flex-col gap-lg" onSubmit={save} noValidate>
              <div className="grid gap-lg sm:grid-cols-2">
                <Field label="Roll number" htmlFor="roll">
                  <Input
                    id="roll"
                    value={draft.roll_number}
                    onChange={(e) => setDraft({ ...draft, roll_number: e.target.value })}
                    autoCapitalize="characters"
                    required
                    className="font-mono tnum"
                  />
                </Field>
                <Field label="Full name" htmlFor="name">
                  <Input
                    id="name"
                    value={draft.full_name}
                    onChange={(e) => setDraft({ ...draft, full_name: e.target.value })}
                    required
                  />
                </Field>
                <Field label="Class" htmlFor="class">
                  <Input
                    id="class"
                    value={draft.class_name}
                    onChange={(e) => setDraft({ ...draft, class_name: e.target.value })}
                  />
                </Field>
                <Field label="Department" htmlFor="dept">
                  <Input
                    id="dept"
                    value={draft.department}
                    onChange={(e) => setDraft({ ...draft, department: e.target.value })}
                  />
                </Field>
                <Field
                  label="Email"
                  htmlFor="email"
                  hint="For notices only. A student can never sign in with it."
                >
                  <Input
                    id="email"
                    type="email"
                    value={draft.email}
                    onChange={(e) => setDraft({ ...draft, email: e.target.value })}
                  />
                </Field>
                <Field
                  label="Status"
                  htmlFor="status"
                  hint="An inactive student cannot sign in, and accrues nothing."
                >
                  <Select
                    id="status"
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
                    A new student cannot sign in until someone issues them a PIN. That is
                    deliberate: an account that anyone could claim by typing a roll number off a
                    notice board would not be much of an account.
                  </span>
                </p>
              )}
            </form>
          </CardBody>
        </Card>
      ) : (
        <div className="flex flex-wrap items-center gap-md">
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by roll number or name"
            aria-label="Search students"
            /* max-w-sm resolves to 8px in this design system — see EmptyState. */
            className="max-w-[22rem]"
          />
          <Button onClick={() => setDraft(EMPTY)}>
            <Icon name="person_add" size={16} />
            Add student
          </Button>
        </div>
      )}

      {!draft && error && <FormError>{error}</FormError>}

      {/* ---- List ---- */}
      <Card>
        <CardHeader>
          <span className="text-body-md text-on-surface">Students</span>
          <Data className="text-label-caps uppercase text-on-surface-variant">{students.length}</Data>
        </CardHeader>
        <CardBody className="p-0">
          {students.length === 0 ? (
            <p className="px-md py-xl text-center text-body-md text-on-surface-variant">
              {search ? "Nobody matches that search." : "No students yet."}
            </p>
          ) : (
            <ul>
              {students.map((student) => (
                <li
                  key={student.id}
                  className="flex flex-wrap items-center justify-between gap-md border-b border-hairline px-md py-sm last:border-b-0"
                >
                  <div className="flex min-w-0 flex-col gap-xs">
                    <span className="flex flex-wrap items-center gap-sm">
                      <Data className="text-on-surface">{student.roll_number}</Data>
                      <span className="truncate text-body-md text-on-surface">{student.full_name}</span>
                      {student.status !== "active" && <TonePill tone="idle" label="Inactive" />}
                      {!student.has_credential ? (
                        <TonePill tone="absent" label="No PIN" />
                      ) : student.must_reset ? (
                        <TonePill tone="paused" label="Must change PIN" />
                      ) : null}
                    </span>
                    <Data className="text-label-caps text-on-surface-variant">
                      {[student.class_name, student.department].filter(Boolean).join(" · ") || "—"}
                      {student.last_login_at
                        ? ` · last signed in ${formatTimestamp(student.last_login_at)}`
                        : " · never signed in"}
                    </Data>
                  </div>

                  <div className="flex shrink-0 items-center gap-sm">
                    <button
                      type="button"
                      onClick={() =>
                        setDraft({
                          id: student.id,
                          roll_number: student.roll_number,
                          full_name: student.full_name,
                          department: student.department ?? "",
                          class_name: student.class_name ?? "",
                          email: student.email ?? "",
                          status: student.status === "active" ? "active" : "inactive",
                        })
                      }
                      className="rounded-control border border-hairline px-md py-sm text-label-caps uppercase text-on-surface transition-colors hover:bg-surface-raised"
                    >
                      Edit
                    </button>

                    {/* Its own capability, because it is the impersonation lever. */}
                    <button
                      type="button"
                      disabled={!mayResetPin || busy}
                      onClick={() => void resetPin(student)}
                      title={
                        mayResetPin
                          ? "Issue a new PIN and show it once"
                          : "You do not hold the permission to reset a PIN"
                      }
                      className={cx(
                        "rounded-control border px-md py-sm text-label-caps uppercase transition-colors",
                        mayResetPin
                          ? "border-hairline text-on-surface-variant hover:bg-surface-raised hover:text-on-surface"
                          : "cursor-not-allowed border-dashed border-hairline text-outline",
                      )}
                    >
                      {student.has_credential ? "Reset PIN" : "Issue PIN"}
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </CardBody>
      </Card>
    </div>
  );
}
