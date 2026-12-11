"use client";

import { useCallback, useEffect, useState } from "react";

type Tester = { student_id: string; authorized_at: string; consented_at: string | null; revoked_at: string | null };

export function TrialTesters({ enabled }: { enabled: boolean }) {
  const [testers, setTesters] = useState<Tester[]>([]);
  const [studentId, setStudentId] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const refresh = useCallback(async () => {
    const response = await fetch("/api/admin/presence/trial-testers", { cache: "no-store" });
    const data = await response.json() as { testers?: Tester[]; message?: string };
    if (response.ok) setTesters(data.testers ?? []);
    else setMessage(data.message ?? "Trial authorizations are unavailable. Apply migration 45 first.");
  }, []);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    fetch("/api/admin/presence/trial-testers", { cache: "no-store" })
      .then(async (response) => {
        const data = await response.json() as { testers?: Tester[]; message?: string };
        if (!response.ok) throw new Error(data.message ?? "Trial authorizations are unavailable. Apply migration 45 first.");
        return data;
      })
      .then((data) => { if (active) setTesters(data.testers ?? []); })
      .catch((error: unknown) => { if (active) setMessage(error instanceof Error ? error.message : "Trial authorizations are unavailable."); });
    return () => { active = false; };
  }, [enabled]);

  if (!enabled) return null;

  async function submit(method: "POST" | "DELETE", id = studentId) {
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/admin/presence/trial-testers", {
        method, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ student_id: id.trim() }),
      });
      const result = await response.json() as { message?: string };
      if (!response.ok) setMessage(result.message ?? "Request refused.");
      else { setMessage(method === "POST" ? "Authorized. The student must separately consent before scanning." : "Authorization revoked and open test session ended."); setStudentId(""); await refresh(); }
    } catch { setMessage("Could not reach the server."); }
    finally { setBusy(false); }
  }

  return <section className="flex flex-col gap-md rounded-card border border-hairline bg-surface p-md">
    <h2 className="text-headline-sm">Wi-Fi fingerprint trial testers</h2>
    <p className="text-body-md text-on-surface-variant">Only authorize consenting test accounts. Students must accept the trial notice themselves. Captured BSSIDs and labeled location scans are retained as experimental data; no attendance is changed.</p>
    {message && <p role="status" className="text-body-sm text-on-surface-variant">{message}</p>}
    <form onSubmit={(event) => { event.preventDefault(); void submit("POST"); }} className="flex flex-wrap gap-sm">
      <label className="sr-only" htmlFor="trial-student-id">Student account ID</label>
      <input id="trial-student-id" className="h-12 min-w-72 rounded-control border border-hairline bg-surface px-md text-on-surface" value={studentId} onChange={(event) => setStudentId(event.target.value)} placeholder="Student account UUID" required />
      <button disabled={busy} className="h-12 rounded-control bg-primary px-md text-on-primary">Authorize tester</button>
    </form>
    <ul className="flex flex-col gap-sm">
      {testers.map((tester) => <li key={tester.student_id} className="flex flex-wrap items-center justify-between gap-sm border-t border-hairline pt-sm">
        <span className="font-mono text-body-sm">{tester.student_id} · {tester.revoked_at ? "revoked" : tester.consented_at ? "consented" : "waiting for consent"}</span>
        {!tester.revoked_at && <button disabled={busy} onClick={() => void submit("DELETE", tester.student_id)} className="rounded-control border border-hairline px-sm py-xs">Revoke</button>}
      </li>)}
    </ul>
  </section>;
}
