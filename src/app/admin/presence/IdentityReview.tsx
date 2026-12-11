"use client";

import { useEffect, useState } from "react";
import { formatDateTime } from "@/lib/time";

type Entry = { id: string; identity_kind: "network_username" | "device_mac"; status: "pending" | "verified"; created_at: string; verified_at: string | null; student: { id: string; roll_number: string; full_name: string; status: string } | null };

export function IdentityReview() {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [message, setMessage] = useState("");
  const [busyId, setBusyId] = useState("");

  async function refresh() {
    const response = await fetch("/api/admin/presence/identities", { cache: "no-store" });
    if (!response.ok) throw new Error("review list unavailable");
    const data = await response.json() as { identities: Entry[] };
    setEntries(data.identities);
  }

  useEffect(() => {
    let active = true;
    fetch("/api/admin/presence/identities", { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error("review list unavailable");
        return await response.json() as { identities: Entry[] };
      })
      .then((data) => { if (active) setEntries(data.identities); })
      .catch(() => { if (active) setMessage("Network identity claims could not be loaded."); });
    return () => { active = false; };
  }, []);

  async function update(entry: Entry, action: "verify" | "revoke") {
    setBusyId(entry.id); setMessage("");
    try {
      const response = await fetch("/api/admin/presence/identities", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, identity_id: entry.id }),
      });
      const data = await response.json() as { message?: string };
      if (!response.ok) setMessage(data.message ?? "Identity claim could not be updated.");
      else { setMessage(action === "verify" ? "Identity verified." : "Identity revoked."); await refresh(); }
    } catch { setMessage("Could not reach the server."); }
    finally { setBusyId(""); }
  }

  return <section className="mt-lg rounded-card border border-hairline bg-surface p-md">
    <h2 className="text-headline-sm">Student network identity claims</h2>
    <p className="mt-sm text-body-md text-on-surface-variant">Verify a pending claim only after checking it against an authorized campus identity source. The submitted identifier itself is never shown here.</p>
    {message && <p className="mt-sm text-body-md" role="status">{message}</p>}
    {entries.length === 0 ? <p className="mt-md text-body-md text-on-surface-variant">No active claims.</p> : <ul className="mt-md flex flex-col gap-sm">{entries.map((entry) => <li key={entry.id} className="flex flex-wrap items-center justify-between gap-md border-t border-hairline pt-sm">
      <div><p className="text-body-md">{entry.student?.full_name ?? "Student record unavailable"} · {entry.student?.roll_number ?? "—"}</p><p className="text-body-sm text-on-surface-variant">{entry.identity_kind === "network_username" ? "Campus network username" : "Device MAC"} · {entry.status === "verified" ? "Verified" : "Pending"} · submitted {formatDateTime(entry.created_at)}</p></div>
      <div className="flex gap-sm">{entry.status === "pending" && <button disabled={busyId === entry.id} onClick={() => void update(entry, "verify")} className="h-10 rounded-control bg-primary px-md text-on-primary">Verify</button>}<button disabled={busyId === entry.id} onClick={() => void update(entry, "revoke")} className="h-10 rounded-control border border-hairline px-md">Revoke</button></div>
    </li>)}</ul>}
  </section>;
}
