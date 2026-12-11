"use client";

import { useEffect, useState, type FormEvent } from "react";
import { formatDateTime } from "@/lib/time";

type State = { controllers: Array<{ id: string; name: string; vendor: string; mode: string; enabled: boolean }>; zones: Array<{ id: string; name: string; kind: string; floor_label: string | null; attendance_eligible: boolean }>; access_points: Array<{ id: string; controller_id: string | null; label: string; bssid: string; ssid: string; enabled: boolean; zone_id: string | null }>; samples: Array<{ id: string; location_label: string; measurement_source: string; captured_at: string }>; health: Array<{ controller_id: string; checked_at: string; healthy: boolean; detail_code: string | null }>; server_time: string };
const empty: State = { controllers: [], zones: [], access_points: [], samples: [], health: [], server_time: "" };

export function PresenceBoard() {
  const [state, setState] = useState<State>(empty);
  const [message, setMessage] = useState("");
  const [simulation, setSimulation] = useState("");
  const [preview, setPreview] = useState("");
  const [busy, setBusy] = useState(false);

  async function refresh() {
    const r = await fetch("/api/admin/presence", { cache: "no-store" });
    if (r.ok) setState(await r.json() as State);
    else setMessage("Presence schema is not installed yet. Apply the prepared migration in a non-production environment first.");
  }
  useEffect(() => {
    let active = true;
    fetch("/api/admin/presence", { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error("schema unavailable");
        return await response.json() as State;
      })
      .then((data) => { if (active) setState(data); })
      .catch(() => { if (active) setMessage("Presence schema is not installed yet. Apply the prepared migration in a non-production environment first."); });
    return () => { active = false; };
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setMessage("");
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const action = String(form.get("action"));
    let body: Record<string, unknown>;
    if (action === "simulate") body = { scenario: form.get("scenario") };
    else if (action === "preview") {
      try {
        const captured = String(form.get("observation_captured_at") ?? "");
        body = { sample_source: form.get("sample_source"), zone_id: form.get("zone_id") || undefined,
          observation_captured_at: captured ? new Date(captured).toISOString() : undefined,
          observations: JSON.parse(String(form.get("observations"))) as unknown };
      } catch { setMessage("Enter a valid scan time and JSON array of BSSID and signal_dbm readings."); setBusy(false); return; }
    }
    else if (action === "sample") {
      try { body = { action, sample: { zone_id: form.get("zone_id"), location_label: form.get("location_label"), measurement_source: form.get("measurement_source"), captured_at: new Date(String(form.get("captured_at"))).toISOString(), measurements: JSON.parse(String(form.get("measurements"))) as unknown } }; }
      catch { setMessage("Enter a valid capture time and JSON array of AP readings."); setBusy(false); return; }
    }
    else if (action === "import_json") {
      try {
        const file = form.get("file");
        if (!(file instanceof File) || file.size > 1_000_000) throw new Error("file");
        const parsed: unknown = JSON.parse(await file.text());
        body = { action, samples: Array.isArray(parsed) ? parsed : (parsed as { samples?: unknown } | null)?.samples };
      } catch { setMessage("Choose a valid JSON file no larger than 1 MB. It must contain an array of samples or { samples: [...] }."); setBusy(false); return; }
    }
    else if (action === "import_csv") {
      try {
        const file = form.get("file");
        if (!(file instanceof File) || file.size > 1_000_000) throw new Error("file");
        body = { action, csv: await file.text() };
      } catch { setMessage("Choose a CSV file no larger than 1 MB."); setBusy(false); return; }
    }
    else if (action === "controller") body = { action, name: form.get("name"), vendor: form.get("vendor"), mode: form.get("mode"), config: {} };
    else if (action === "zone") body = { action, name: form.get("name"), kind: form.get("kind"), floor_label: form.get("floor_label") || null, attendance_eligible: form.get("attendance_eligible") === "on" };
    else if (action === "update_zone") body = { action, id: form.get("id"), name: form.get("name"), kind: form.get("kind"), floor_label: form.get("floor_label") || null, attendance_eligible: form.get("attendance_eligible") === "on" };
    else if (action === "access_point") body = { action, controller_id: form.get("controller_id"), zone_id: form.get("zone_id") || null, label: form.get("name"), bssid: form.get("bssid"), ssid: form.get("ssid") };
    else if (action === "update_access_point") body = { action, id: form.get("id"), zone_id: form.get("zone_id") || null, label: form.get("label") };
    else if (action === "set_controller" || action === "set_access_point") body = { action, id: form.get("id"), enabled: form.get("enabled") === "true" };
    else body = { action, csv: form.get("csv") };
    try {
      const endpoint = action === "simulate" ? "/api/admin/presence/simulate" : action === "preview" ? "/api/admin/presence/preview" : "/api/admin/presence";
      const r = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const result = await r.json() as { error?: string; message?: string; imported?: number; result?: unknown; persisted?: boolean; attendance_changed?: boolean };
      if (!r.ok) setMessage(result.message ?? result.error ?? "Request refused.");
      else if (action === "simulate") { setSimulation(JSON.stringify(result, null, 2)); setMessage("Development simulation completed. Nothing was persisted and attendance did not change."); }
      else if (action === "preview") { setPreview(JSON.stringify(result, null, 2)); setMessage("Calibration preview completed. Nothing was persisted and attendance did not change."); }
      else {
        const update = action.startsWith("set_") || action.startsWith("update_");
        setMessage(action === "import_csv" || action === "import_json" || action === "sample" ? `Saved ${result.imported} calibration sample${result.imported === 1 ? "" : "s"}.` : update ? "Infrastructure settings updated." : "Saved. New controllers and access points start disabled.");
        if (!update) formElement.reset();
        await refresh();
      }
    } catch { setMessage("Could not reach the server."); }
    finally { setBusy(false); }
  }

  const input = "h-12 rounded-control border border-hairline bg-surface px-md text-on-surface";
  const latestHealth = new Map<string, State["health"][number]>();
  for (const heartbeat of state.health) if (!latestHealth.has(heartbeat.controller_id)) latestHealth.set(heartbeat.controller_id, heartbeat);
  return <div className="flex flex-col gap-lg">
    <header><h1 className="text-headline-lg font-geist">Network presence setup</h1><p className="text-body-md text-on-surface-variant">Controllers and access points start disabled. Network attendance requires both server feature flags and a lecture explicitly configured with an approved zone.</p></header>
    {message && <p role="status" className="rounded-control border border-hairline bg-surface px-md py-sm text-body-md">{message}</p>}
    <section className="grid gap-md lg:grid-cols-2">
      <form onSubmit={submit} className="flex flex-col gap-sm rounded-card border border-hairline bg-surface p-md">
        <h2 className="text-headline-sm">Register controller</h2><input type="hidden" name="action" value="controller" />
        <input className={input} name="name" placeholder="Controller label" required />
        <select className={input} name="vendor"><option value="other">Unknown / other</option>{["radius","unifi","omada","meraki","aruba","mikrotik","cisco"].map(x=><option key={x}>{x}</option>)}</select>
        <select className={input} name="mode"><option value="push">Push</option><option value="poll">Poll</option></select>
        <p className="text-body-md text-on-surface-variant">Credentials stay on an authorized campus agent. Registration is disabled by default.</p><button disabled={busy} className="h-12 rounded-control bg-primary px-md text-on-primary">Save disabled controller</button>
      </form>
      <form onSubmit={submit} className="flex flex-col gap-sm rounded-card border border-hairline bg-surface p-md">
        <h2 className="text-headline-sm">Development simulation</h2><input type="hidden" name="action" value="simulate" />
        <p className="text-body-md text-on-surface-variant">Requires a development server and IVB_PRESENCE_SIMULATION_ENABLED=true. Results are calculated in memory only; no attendance or observations are written.</p>
        <select className={input} name="scenario">{["classroom","corridor","ambiguous","roaming","stale"].map(x=><option key={x}>{x}</option>)}</select>
        <button disabled={busy} className="h-12 rounded-control border border-hairline px-md">Run non-persistent simulation</button>
      </form>
      <form onSubmit={submit} className="flex flex-col gap-sm rounded-card border border-hairline bg-surface p-md">
        <h2 className="text-headline-sm">Preview a calibration match</h2><input type="hidden" name="action" value="preview" />
        <p className="text-body-md text-on-surface-variant">Classifies a supplied scan against up to 500 stored samples of the same source. Scans expire after 90 seconds; calibration is accepted for 30 days. This diagnostic never affects attendance.</p>
        <select className={input} name="sample_source">{["controller","manual","phone"].map(x=><option key={x}>{x}</option>)}</select>
        <select className={input} name="zone_id"><option value="">All zones</option>{state.zones.map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select>
        <label className="text-label-md" htmlFor="preview-captured-at">Scan captured at (optional)</label><input id="preview-captured-at" className={input} name="observation_captured_at" type="datetime-local" />
        <textarea className="min-h-32 rounded-control border border-hairline bg-surface px-md py-sm text-on-surface" name="observations" placeholder={'[{"bssid":"aa:bb:cc:dd:ee:ff","signal_dbm":-54},{"bssid":"aa:bb:cc:dd:ee:01","signal_dbm":-68}]'} required />
        <button disabled={busy} className="h-12 rounded-control border border-hairline px-md">Preview classification</button>
      </form>
      <form onSubmit={submit} className="flex flex-col gap-sm rounded-card border border-hairline bg-surface p-md">
        <h2 className="text-headline-sm">Create campus zone</h2><input type="hidden" name="action" value="zone" />
        <input className={input} name="name" placeholder="Zone name" required /><input className={input} name="floor_label" placeholder="Floor (optional)" />
        <select className={input} name="kind">{["classroom","lecture_hall","corridor","cafeteria","library","parking","entrance","excluded","other"].map(x=><option key={x}>{x}</option>)}</select>
        <label className="flex gap-sm"><input type="checkbox" name="attendance_eligible" />Eligible area (metadata only)</label><button disabled={busy} className="h-12 rounded-control bg-primary px-md text-on-primary">Save zone</button>
      </form>
      <form onSubmit={submit} className="flex flex-col gap-sm rounded-card border border-hairline bg-surface p-md">
        <h2 className="text-headline-sm">Register access point</h2><input type="hidden" name="action" value="access_point" />
        <select className={input} name="controller_id" required><option value="">Choose controller</option>{state.controllers.map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select>
        <select className={input} name="zone_id"><option value="">Unmapped zone</option>{state.zones.map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select>
        <input className={input} name="name" placeholder="AP label" required /><input className={input} name="bssid" placeholder="aa:bb:cc:dd:ee:ff" required /><input className={input} name="ssid" placeholder="SSID" required />
        <button disabled={busy} className="h-12 rounded-control bg-primary px-md text-on-primary">Save disabled AP</button>
      </form>
      <form onSubmit={submit} className="flex flex-col gap-sm rounded-card border border-hairline bg-surface p-md">
        <h2 className="text-headline-sm">Add a calibration sample</h2><input type="hidden" name="action" value="sample" />
        <select className={input} name="zone_id" required><option value="">Choose zone</option>{state.zones.map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select>
        <input className={input} name="location_label" placeholder="Location label" required />
        <select className={input} name="measurement_source">{["manual","controller","phone"].map(x=><option key={x}>{x}</option>)}</select>
        <input className={input} name="captured_at" type="datetime-local" required />
        <textarea className="min-h-28 rounded-control border border-hairline bg-surface px-md py-sm text-on-surface" name="measurements" placeholder={'[{"bssid":"aa:bb:cc:dd:ee:ff","signal_dbm":-54},{"bssid":"aa:bb:cc:dd:ee:01","signal_dbm":-68}]'} required />
        <button disabled={busy} className="h-12 rounded-control bg-primary px-md text-on-primary">Save sample</button>
      </form>
      <form onSubmit={submit} className="flex flex-col gap-sm rounded-card border border-hairline bg-surface p-md">
        <h2 className="text-headline-sm">Import calibration JSON</h2><input type="hidden" name="action" value="import_json" />
        <p className="text-body-md text-on-surface-variant">Choose a .json file containing an array of samples or an object with a samples array (max 1 MB).</p>
        <input className={input} type="file" name="file" accept="application/json,.json" required />
        <button disabled={busy} className="h-12 rounded-control bg-primary px-md text-on-primary">Import JSON</button>
      </form>
      <form onSubmit={submit} className="flex flex-col gap-sm rounded-card border border-hairline bg-surface p-md">
        <h2 className="text-headline-sm">Import calibration CSV</h2><input type="hidden" name="action" value="import_csv" />
        <p className="text-body-md text-on-surface-variant">Headers: sample_id, zone_id, location_label, captured_at, source, bssid, signal_dbm. One AP reading per row; quoted fields and embedded newlines are supported. Phone and controller samples remain distinct.</p>
        <input className={input} type="file" name="file" accept="text/csv,.csv" required />
        <button disabled={busy} className="h-12 rounded-control bg-primary px-md text-on-primary">Import samples</button>
      </form>
    </section>
    {simulation && <pre className="overflow-auto rounded-card border border-hairline bg-surface p-md text-body-sm" aria-live="polite">{simulation}</pre>}
    {preview && <pre className="overflow-auto rounded-card border border-hairline bg-surface p-md text-body-sm" aria-live="polite">{preview}</pre>}
    <section className="rounded-card border border-hairline bg-surface p-md"><h2 className="text-headline-sm">Registered infrastructure</h2><p>Controllers {state.controllers.length} · Zones {state.zones.length} · APs {state.access_points.length} · Samples {state.samples.length}</p>
      <h3 className="mt-md text-title-md">Zones</h3>
      {state.zones.length === 0 ? <p>No zones registered.</p> : <ul className="mt-sm flex flex-col gap-md">{state.zones.map((zone) => <li key={zone.id} className="border-t border-hairline pt-sm"><form onSubmit={submit} className="flex flex-wrap items-center gap-sm"><input type="hidden" name="action" value="update_zone" /><input type="hidden" name="id" value={zone.id} /><input className={input} name="name" defaultValue={zone.name} required /><select className={input} name="kind" defaultValue={zone.kind}>{["classroom","lecture_hall","corridor","cafeteria","library","parking","entrance","excluded","other"].map((kind)=><option key={kind}>{kind}</option>)}</select><input className={input} name="floor_label" defaultValue={zone.floor_label ?? ""} placeholder="Floor" /><label className="flex gap-xs"><input type="checkbox" name="attendance_eligible" defaultChecked={zone.attendance_eligible} />Attendance eligible</label><button disabled={busy} className="rounded-control border border-hairline px-sm py-xs">Save zone</button></form></li>)}</ul>}
      <h3 className="mt-md text-title-md">Controller health</h3>
      {state.controllers.length === 0 ? <p>No controllers registered.</p> : <ul className="mt-sm flex flex-col gap-sm">{state.controllers.map((controller) => {
        const heartbeat = latestHealth.get(controller.id);
        const ageSeconds = heartbeat && state.server_time ? Math.max(0, (Date.parse(state.server_time) - Date.parse(heartbeat.checked_at)) / 1000) : Infinity;
        const status = !controller.enabled ? "Disabled" : !heartbeat ? "No heartbeat" : ageSeconds > 300 ? "Stale (>5 min)" : heartbeat.healthy ? "Healthy" : `Unhealthy (${heartbeat.detail_code ?? "unknown"})`;
        return <li key={controller.id} className="flex flex-wrap justify-between gap-sm border-t border-hairline pt-sm"><span>{controller.name} · {controller.vendor} · {controller.mode}</span><span>{status}{heartbeat ? ` · last report ${formatDateTime(heartbeat.checked_at)}` : ""}</span><form onSubmit={submit}><input type="hidden" name="action" value="set_controller" /><input type="hidden" name="id" value={controller.id} /><input type="hidden" name="enabled" value={controller.enabled ? "false" : "true"} /><button disabled={busy} className="rounded-control border border-hairline px-sm py-xs">{controller.enabled ? "Disable" : "Enable"}</button></form></li>;
      })}</ul>}
      <h3 className="mt-md text-title-md">Access points</h3>
      {state.access_points.length === 0 ? <p>No access points registered.</p> : <ul className="mt-sm flex flex-col gap-md">{state.access_points.map((point) => <li key={point.id} className="border-t border-hairline pt-sm"><div className="flex flex-wrap justify-between gap-sm"><span>{point.bssid} · {point.ssid} · {point.enabled ? "Enabled" : "Disabled"}</span><form onSubmit={submit}><input type="hidden" name="action" value="set_access_point" /><input type="hidden" name="id" value={point.id} /><input type="hidden" name="enabled" value={point.enabled ? "false" : "true"} /><button disabled={busy} className="rounded-control border border-hairline px-sm py-xs">{point.enabled ? "Disable" : "Enable"}</button></form></div><form onSubmit={submit} className="mt-sm flex flex-wrap items-center gap-sm"><input type="hidden" name="action" value="update_access_point" /><input type="hidden" name="id" value={point.id} /><input className={input} name="label" defaultValue={point.label} required /><select className={input} name="zone_id" defaultValue={point.zone_id ?? ""}><option value="">Unmapped zone</option>{state.zones.map((zone)=><option key={zone.id} value={zone.id}>{zone.name}</option>)}</select><button disabled={busy || point.enabled} className="rounded-control border border-hairline px-sm py-xs">Save mapping</button>{point.enabled && <span className="text-body-sm text-on-surface-variant">Disable before editing the mapping.</span>}</form></li>)}</ul>}
      <p className="mt-sm text-body-sm text-on-surface-variant">Health is based on signed agent reports. A stale signal indicates missing reports, not a confirmed hardware failure.</p>
    </section>
  </div>;
}
