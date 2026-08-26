"use client";

import { useMemo, useState } from "react";

import { Card, CardBody, CardHeader, Data, Icon, Input, cx } from "@/components/ui";

export interface CapabilityRow {
  code: string;
  label: string;
  description: string;
  is_grantable: boolean;
  not_grantable_reason: string | null;
}

export interface StaffRow {
  id: string;
  full_name: string;
  email: string;
  staff_code: string | null;
  department: string | null;
  base_role: string;
  status: string;
  implicit_all: boolean;
  granted: string[];
  is_self: boolean;
}

export function StaffAccessBoard({
  capabilities,
  staff: initialStaff,
}: {
  capabilities: CapabilityRow[];
  staff: StaffRow[];
}) {
  const [staff, setStaff] = useState(initialStaff);
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(
    initialStaff.find((person) => !person.implicit_all && !person.is_self)?.id ?? null,
  );
  const [pending, setPending] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);

  const filtered = useMemo(() => {
    const needle = search.trim().toLowerCase();
    if (!needle) return staff;
    return staff.filter(
      (person) =>
        person.full_name.toLowerCase().includes(needle) ||
        person.email.toLowerCase().includes(needle) ||
        (person.staff_code ?? "").toLowerCase().includes(needle),
    );
  }, [staff, search]);

  const selected = staff.find((person) => person.id === selectedId) ?? null;

  async function toggle(capabilityCode: string, enabled: boolean) {
    if (!selected) return;
    setPending(capabilityCode);
    setMessage(null);

    try {
      const response = await fetch(`/api/admin/staff-access/${selected.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ capability_code: capabilityCode, enabled }),
      });
      const payload = (await response.json()) as { status?: string; message?: string };

      if (!response.ok) {
        setMessage({ tone: "error", text: payload.message ?? "That change was refused." });
        return;
      }

      setStaff((rows) =>
        rows.map((person) =>
          person.id === selected.id
            ? {
                ...person,
                granted: enabled
                  ? [...new Set([...person.granted, capabilityCode])]
                  : person.granted.filter((code) => code !== capabilityCode),
              }
            : person,
        ),
      );
      setMessage({
        tone: "ok",
        text: enabled
          ? `Granted. ${selected.full_name.split(" ")[0]} sees it on their next page load.`
          : `Revoked. It is refused on their very next request.`,
      });
    } catch {
      setMessage({ tone: "error", text: "Could not reach the server." });
    } finally {
      setPending(null);
    }
  }

  return (
    <div className="grid gap-lg lg:grid-cols-[320px_1fr]">
      {/* ---- Staff list ---- */}
      <Card className="h-fit">
        <CardHeader>
          <span className="text-body-md text-on-surface">Staff</span>
        </CardHeader>
        <CardBody className="flex flex-col gap-sm p-md">
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search by name, email or staff code"
            aria-label="Search staff"
          />
          <ul className="-mx-md mt-sm max-h-[420px] overflow-y-auto">
            {filtered.map((person) => (
              <li key={person.id}>
                <button
                  type="button"
                  onClick={() => setSelectedId(person.id)}
                  className={cx(
                    "flex w-full flex-col items-start gap-xs border-b border-hairline px-md py-sm text-left transition-colors",
                    person.id === selectedId ? "bg-surface-raised" : "hover:bg-surface-raised",
                  )}
                >
                  <span className="flex w-full items-center justify-between gap-sm">
                    <span className="truncate text-body-md text-on-surface">{person.full_name}</span>
                    {person.base_role === "admin" && (
                      <span className="shrink-0 rounded-full border border-primary/30 bg-primary/15 px-sm text-label-caps uppercase text-primary">
                        Admin
                      </span>
                    )}
                  </span>
                  <Data className="truncate text-label-caps text-on-surface-variant">{person.email}</Data>
                </button>
              </li>
            ))}
          </ul>
        </CardBody>
      </Card>

      {/* ---- Capability toggles ---- */}
      {!selected ? (
        <Card>
          <CardBody>
            <p className="text-body-md text-on-surface-variant">Choose a staff member to manage their access.</p>
          </CardBody>
        </Card>
      ) : (
        <Card>
          <CardHeader>
            <div className="flex flex-col">
              <span className="text-body-md text-on-surface">{selected.full_name}</span>
              <Data className="text-label-caps text-on-surface-variant">
                {selected.staff_code ?? selected.email}
              </Data>
            </div>
            {message && (
              <span
                className={cx(
                  "text-body-md",
                  message.tone === "ok" ? "text-primary" : "text-error",
                )}
                role="status"
              >
                {message.text}
              </span>
            )}
          </CardHeader>

          <CardBody className="p-0">
            {selected.implicit_all && (
              <p className="flex items-start gap-sm border-b border-hairline px-md py-sm text-body-md text-on-surface-variant">
                <Icon name="shield_person" size={16} className="mt-0.5 shrink-0 text-primary" />
                <span>
                  This is an administrator. They hold every capability implicitly, so there are no
                  grants to switch — seeding grant rows for an admin is how you end up locking out
                  your last one.
                </span>
              </p>
            )}

            {selected.is_self && !selected.implicit_all && (
              <p className="border-b border-hairline px-md py-sm text-body-md text-status-paused">
                You cannot change your own access.
              </p>
            )}

            <ul>
              {capabilities.map((capability) => {
                const held = selected.granted.includes(capability.code);
                const locked =
                  !capability.is_grantable || selected.implicit_all || selected.is_self;

                return (
                  <li
                    key={capability.code}
                    className="flex items-start justify-between gap-md border-b border-hairline px-md py-sm last:border-b-0"
                  >
                    <div className="flex min-w-0 flex-col gap-xs">
                      <span className="text-body-md text-on-surface">{capability.label}</span>
                      <span className="text-body-md text-on-surface-variant">{capability.description}</span>

                      {/* Non-grantable capabilities are shown DISABLED WITH THE REASON, not
                          hidden. An administrator should be able to see that the limit exists
                          and why it exists. */}
                      {!capability.is_grantable && capability.not_grantable_reason && (
                        <span className="mt-xs flex items-start gap-sm text-body-md text-status-paused">
                          <Icon name="lock" size={14} className="mt-0.5 shrink-0" />
                          {capability.not_grantable_reason}
                        </span>
                      )}
                    </div>

                    <Toggle
                      checked={selected.implicit_all ? true : held}
                      disabled={locked || pending === capability.code}
                      busy={pending === capability.code}
                      label={capability.label}
                      onChange={(next) => toggle(capability.code, next)}
                    />
                  </li>
                );
              })}
            </ul>
          </CardBody>
        </Card>
      )}
    </div>
  );
}

function Toggle({
  checked,
  disabled,
  busy,
  label,
  onChange,
}: {
  checked: boolean;
  disabled: boolean;
  busy: boolean;
  label: string;
  onChange: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cx(
        "relative mt-1 h-6 w-11 shrink-0 rounded-full border transition-colors",
        checked ? "border-primary bg-primary/30" : "border-hairline bg-surface-raised",
        disabled ? "cursor-not-allowed opacity-40" : "cursor-pointer",
      )}
    >
      <span
        className={cx(
          "absolute top-[3px] h-4 w-4 rounded-full transition-all",
          checked ? "left-[23px] bg-primary" : "left-[3px] bg-outline",
          busy && "animate-pulse",
        )}
      />
    </button>
  );
}
