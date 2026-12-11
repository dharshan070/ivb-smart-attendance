"use client";

import { useEffect, useState, type FormEvent } from "react";

type Identity = { id: string; identity_kind: "network_username" | "device_mac"; status: "pending" | "verified"; created_at: string };

export function NetworkIdentity() {
  const [identity, setIdentity] = useState<Identity | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  async function refresh() {
    const response = await fetch("/api/student/network-identity", { cache: "no-store" });
    if (response.ok) {
      const data = await response.json() as { identity: Identity | null };
      setIdentity(data.identity);
    } else setMessage("Network identity status is unavailable.");
    setLoaded(true);
  }

  useEffect(() => {
    let active = true;
    fetch("/api/student/network-identity", { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error("unavailable");
        return await response.json() as { identity: Identity | null };
      })
      .then((data) => { if (active) { setIdentity(data.identity); setLoaded(true); } })
      .catch(() => { if (active) { setMessage("Network identity status is unavailable."); setLoaded(true); } });
    return () => { active = false; };
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setMessage("");
    const form = new FormData(event.currentTarget);
    try {
      const response = await fetch("/api/student/network-identity", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ identity_kind: form.get("identity_kind"), value: form.get("value") }),
      });
      const data = await response.json() as { message?: string; status?: string };
      if (!response.ok) setMessage(data.message ?? "The claim could not be submitted.");
      else { setMessage("Claim submitted for staff verification. The identifier value is not stored in the database."); event.currentTarget.reset(); await refresh(); }
    } catch { setMessage("Could not reach the server."); }
    finally { setBusy(false); }
  }

  async function withdraw() {
    setBusy(true); setMessage("");
    try {
      const response = await fetch("/api/student/network-identity", { method: "DELETE" });
      const data = await response.json() as { message?: string };
      if (!response.ok) setMessage(data.message ?? "The claim could not be withdrawn.");
      else { setMessage("Claim withdrawn."); await refresh(); }
    } catch { setMessage("Could not reach the server."); }
    finally { setBusy(false); }
  }

  return <section className="rounded-card border border-hairline bg-surface p-md">
    <h2 className="text-headline-sm">Campus network identity</h2>
    <p className="mt-sm text-body-md text-on-surface-variant">This optional claim helps staff match authorized campus network records. It does not itself prove attendance. The server stores a keyed hash, and staff must verify the claim before it can be used.</p>
    {message && <p role="status" className="mt-sm text-body-md text-on-surface-variant">{message}</p>}
    {loaded && identity ? <div className="mt-md flex flex-wrap items-center justify-between gap-sm">
      <p className="text-body-md">{identity.identity_kind === "network_username" ? "Network username" : "Device MAC"} · {identity.status === "verified" ? "Verified" : "Pending staff review"}</p>
      <button type="button" disabled={busy} onClick={() => void withdraw()} className="h-11 rounded-control border border-hairline px-md">Withdraw claim</button>
    </div> : loaded ? <form onSubmit={submit} className="mt-md flex flex-col gap-sm">
      <label className="text-label-md" htmlFor="network-identity-kind">Identifier type</label>
      <select id="network-identity-kind" name="identity_kind" className="h-12 rounded-control border border-hairline bg-surface px-md text-on-surface"><option value="network_username">Campus network username</option><option value="device_mac">Device MAC address</option></select>
      <label className="text-label-md" htmlFor="network-identity-value">Network identifier</label>
      <input id="network-identity-value" name="value" autoComplete="off" minLength={3} maxLength={200} required className="h-12 rounded-control border border-hairline bg-surface px-md text-on-surface" placeholder="Username or aa:bb:cc:dd:ee:ff" />
      <button disabled={busy} className="h-12 rounded-control bg-primary px-md text-on-primary">Submit for verification</button>
    </form> : <p className="mt-md text-body-md">Loading network identity status…</p>}
  </section>;
}
