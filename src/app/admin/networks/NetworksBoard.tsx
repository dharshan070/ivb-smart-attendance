"use client";

import { useState, type FormEvent } from "react";

import { Button, Card, CardBody, CardHeader, Data, Field, FormError, Icon, Input, cx } from "@/components/ui";
import { TonePill } from "@/components/ui/progress";
import type { AllowedNetwork } from "@/lib/supabase/rpc";
import { formatDate } from "@/lib/time";

export function NetworksBoard({
  initialNetworks,
  lecturesRequiring,
}: {
  initialNetworks: AllowedNetwork[];
  lecturesRequiring: number;
}) {
  const [networks, setNetworks] = useState(initialNetworks);
  const [label, setLabel] = useState("");
  const [cidr, setCidr] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<string | null>(null);

  const [whoami, setWhoami] = useState<{
    your_address: string | null;
    on_campus: boolean;
    matched: string | null;
    suggested_cidr: string | null;
  } | null>(null);
  const [checking, setChecking] = useState(false);

  const activeCount = networks.filter((network) => network.is_active).length;

  async function checkMyConnection() {
    setChecking(true);
    try {
      const response = await fetch("/api/admin/networks/whoami");
      if (response.ok) setWhoami(await response.json());
    } catch {
      setWhoami(null);
    } finally {
      setChecking(false);
    }
  }

  async function refresh() {
    const response = await fetch("/api/admin/networks");
    if (response.ok) {
      const body = (await response.json()) as { networks?: AllowedNetwork[] };
      setNetworks(body.networks ?? []);
    }
  }

  async function add(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);

    try {
      const response = await fetch("/api/admin/networks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label, cidr }),
      });
      const body = (await response.json()) as { message?: string };

      if (!response.ok) {
        setError(body.message ?? "That range was refused.");
        return;
      }
      setLabel("");
      setCidr("");
      await refresh();
    } catch {
      setError("Could not reach the server.");
    } finally {
      setBusy(false);
    }
  }

  async function toggle(id: string, isActive: boolean) {
    setPending(id);
    setError(null);
    try {
      const response = await fetch(`/api/admin/networks/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ is_active: isActive }),
      });
      if (!response.ok) {
        const body = (await response.json()) as { message?: string };
        setError(body.message ?? "That change was refused.");
        return;
      }
      await refresh();
    } catch {
      setError("Could not reach the server.");
    } finally {
      setPending(null);
    }
  }

  return (
    <div className="flex flex-col gap-lg">
      {/* What this check actually proves. Stated first, deliberately. */}
      <Card>
        <CardBody className="flex flex-col gap-sm">
          <h2 className="text-headline-sm font-geist text-on-surface">What this check proves</h2>
          <p className="text-body-md text-on-surface-variant">
            That a request reached us from an address the college owns. It does{" "}
            <strong className="text-on-surface">not</strong> prove who is holding the phone — every
            student on campus shares the same public address, so a student on campus Wi-Fi can pass
            this check for a friend who is at home.
          </p>
          <p className="text-body-md text-on-surface-variant">
            A browser cannot read which Wi-Fi network a device is joined to. Nothing in this system
            claims otherwise. Treat this as a coarse gate; establishing that the right person is
            present is what facial verification is for.
          </p>
        </CardBody>
      </Card>

      {/* The state that actually matters. */}
      {activeCount === 0 && lecturesRequiring > 0 && (
        <Card className="border-status-paused/40">
          <CardBody className="flex items-start gap-sm">
            <Icon name="warning" size={18} className="mt-0.5 shrink-0 text-status-paused" />
            <p className="text-body-md text-on-surface">
              <strong>{lecturesRequiring}</strong>{" "}
              {lecturesRequiring === 1 ? "lecture requires" : "lectures require"} the college network,
              but no range is switched on. Those students cannot accrue time until you add one — the
              check fails closed rather than waving everyone through.
            </p>
          </CardBody>
        </Card>
      )}

      {/* Setting up an allowlist without this is guesswork: the address the college is seen
          as from outside is not the address any device shows you. */}
      <Card>
        <CardHeader>
          <span className="text-body-md text-on-surface">Check this connection</span>
        </CardHeader>
        <CardBody className="flex flex-col gap-md">
          <p className="text-body-md text-on-surface-variant">
            Sitting on the network you want to allow? This shows the address the server actually
            sees, which is the value to enter below.
          </p>

          <Button type="button" variant="ghost" onClick={() => void checkMyConnection()} disabled={checking}>
            <Icon name="wifi_find" size={16} />
            {checking ? "Checking…" : "Check my connection"}
          </Button>

          {whoami && (
            <div className="flex flex-col gap-sm rounded-control border border-hairline bg-background p-md">
              <div className="flex flex-wrap items-center justify-between gap-sm">
                <span className="text-label-caps uppercase text-on-surface-variant">
                  Server sees you at
                </span>
                <TonePill
                  tone={whoami.on_campus ? "counting" : "paused"}
                  label={whoami.on_campus ? `Counts as ${whoami.matched}` : "Not on an allowed network"}
                />
              </div>

              <Data className="break-all text-body-lg text-on-surface">
                {whoami.your_address ?? "unknown"}
              </Data>

              {!whoami.on_campus && whoami.suggested_cidr && (
                <button
                  type="button"
                  onClick={() => {
                    setCidr(whoami.suggested_cidr!);
                    setLabel((current) => current || "This connection");
                  }}
                  className="w-fit text-body-md text-primary underline-offset-4 hover:underline"
                >
                  Use {whoami.suggested_cidr} in the form below
                </button>
              )}

              <p className="text-body-md text-on-surface-variant">
                On home or mobile broadband this address usually changes over time, so a range
                added from it will stop matching. A college line is normally fixed — confirm with
                whoever runs the network before relying on it.
              </p>
            </div>
          )}
        </CardBody>
      </Card>

      <Card>
        <CardHeader>
          <span className="text-body-md text-on-surface">Add a range</span>
        </CardHeader>
        <CardBody>
          <form className="flex flex-col gap-lg" onSubmit={add} noValidate>
            <div className="grid gap-lg sm:grid-cols-2">
              <Field label="Name" htmlFor="label" hint="What this range is, for the next administrator.">
                <Input
                  id="label"
                  value={label}
                  onChange={(event) => setLabel(event.target.value)}
                  placeholder="Main campus Wi-Fi"
                  maxLength={120}
                  required
                />
              </Field>
              <Field label="Range (CIDR)" htmlFor="cidr" hint="For example 10.20.0.0/16 or 203.0.113.0/24.">
                <Input
                  id="cidr"
                  value={cidr}
                  onChange={(event) => setCidr(event.target.value)}
                  placeholder="10.20.0.0/16"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  maxLength={64}
                  required
                  className="font-mono tnum"
                />
              </Field>
            </div>

            <FormError>{error}</FormError>

            <Button type="submit" disabled={busy || label.trim() === "" || cidr.trim() === ""}>
              {busy ? "Adding…" : "Add range"}
            </Button>
          </form>
        </CardBody>
      </Card>

      <Card>
        <CardHeader>
          <span className="text-body-md text-on-surface">Campus ranges</span>
          <Data className="text-label-caps uppercase text-on-surface-variant">
            {activeCount} active of {networks.length}
          </Data>
        </CardHeader>
        <CardBody className="p-0">
          {networks.length === 0 ? (
            <p className="px-md py-xl text-center text-body-md text-on-surface-variant">
              No ranges yet. Until one is added, any lecture that requires the college network will
              refuse to count time.
            </p>
          ) : (
            <ul>
              {networks.map((network) => (
                <li
                  key={network.id}
                  className="flex items-center justify-between gap-md border-b border-hairline px-md py-sm last:border-b-0"
                >
                  <div className="flex min-w-0 flex-col gap-xs">
                    <span className="flex items-center gap-sm">
                      <span className="truncate text-body-md text-on-surface">{network.label}</span>
                      <TonePill
                        tone={network.is_active ? "counting" : "idle"}
                        label={network.is_active ? "Active" : "Off"}
                      />
                    </span>
                    <Data className="text-label-caps text-on-surface-variant">
                      {network.cidr}
                      {network.created_by ? ` · added by ${network.created_by}` : ""}
                      {` · ${formatDate(network.created_at)}`}
                    </Data>
                  </div>

                  <button
                    type="button"
                    disabled={pending === network.id}
                    onClick={() => void toggle(network.id, !network.is_active)}
                    className={cx(
                      "shrink-0 rounded-control border px-md py-sm text-label-caps uppercase transition-colors",
                      network.is_active
                        ? "border-hairline text-on-surface-variant hover:bg-surface-raised"
                        : "border-primary/40 text-primary hover:bg-primary/10",
                      pending === network.id && "opacity-50",
                    )}
                  >
                    {network.is_active ? "Switch off" : "Switch on"}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </CardBody>
      </Card>

      <p className="flex items-start gap-sm text-body-md text-on-surface-variant">
        <Icon name="info" size={16} className="mt-0.5 shrink-0" />
        <span>
          Ranges are switched off, never deleted. A range that was active while attendance was being
          earned is part of the explanation for that attendance, and the audit log keeps it.
        </span>
      </p>
    </div>
  );
}
