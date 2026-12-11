"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

import { nativeWifiScan, type WifiScanResult } from "@/lib/native/bridge";
import { formatTimestamp } from "@/lib/time";
import { trialErrorRates, type TrialLocation } from "@/lib/wifi-trial/fingerprint";

type Sample = {
  id: string; actual_location: TrialLocation; sample_source: string; captured_at: string | null;
  scan_freshness_ms: number | null; connected_ssid: string | null; connected_bssid: string | null;
  wifi_connection_status: "connected" | "disconnected" | "unknown";
  measurements: Array<{ bssid: string; signal_dbm: number; frequency_band?: string; frequency_mhz?: number | null }>;
  classification: string; similarity_score: number | null; predicted_location: TrialLocation | null; device_category: string | null; created_at: string;
};
type Session = { id: string; device_category: string; started_at: string } | null;
type State = { enabled: boolean; authorized?: boolean; consented?: boolean; active_session?: Session; samples?: Sample[]; evaluation_samples?: Array<{ actualLocation: TrialLocation; classification: string }>; message?: string };
type ScanBody = { source: "android_scan" | "manual_entry"; captured_at: string; scan_freshness_ms?: number | null; connected_ssid?: string | null; connected_bssid?: string | null; wifi_connection_status: "connected" | "disconnected" | "unknown"; measurements: Array<{ bssid: string; signal_dbm: number; frequency_band: string; frequency_mhz?: number | null }> };

const locations: Array<{ value: TrialLocation; label: string }> = [
  { value: "7TH_CLASSROOM", label: "7th floor classroom" }, { value: "7TH_CORRIDOR", label: "7th floor corridor" },
  { value: "3RD_FLOOR", label: "3rd floor" }, { value: "2ND_FLOOR", label: "2nd floor" },
  { value: "1ST_FLOOR", label: "1st floor" }, { value: "GROUND_FLOOR", label: "Ground floor" },
  { value: "PARKING", label: "Parking" }, { value: "OTHER", label: "Other location" },
];
const locationName = (value: TrialLocation | null | undefined) => locations.find((location) => location.value === value)?.label ?? "No location match";
const inputClass = "h-12 rounded-control border border-hairline bg-surface px-md text-on-surface";

export function WifiTrialDashboard() {
  const [state, setState] = useState<State | null>(null);
  const [location, setLocation] = useState<TrialLocation>("7TH_CLASSROOM");
  const [deviceCategory, setDeviceCategory] = useState("Android test phone A");
  const [intervalSeconds, setIntervalSeconds] = useState(60);
  const [autoScan, setAutoScan] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);
  const [manualJson, setManualJson] = useState("");
  const [manualConnectedBssid, setManualConnectedBssid] = useState("");
  const [manualConnectionStatus, setManualConnectionStatus] = useState<"connected" | "disconnected" | "unknown">("unknown");
  const [manualConnectedSsid, setManualConnectedSsid] = useState("");
  const [manualCapturedAt, setManualCapturedAt] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(0);
  const activeSession = state?.active_session ?? null;
  const refresh = useCallback(async () => {
    const response = await fetch("/api/student/wifi-trial", { cache: "no-store" });
    const data = await response.json() as State;
    if (response.ok) setState(data); else setMessage(data.message ?? "Trial status could not be loaded.");
  }, []);

  useEffect(() => {
    let active = true;
    fetch("/api/student/wifi-trial", { cache: "no-store" })
      .then(async (response) => {
        const data = await response.json() as State;
        if (!response.ok) throw new Error(data.message ?? "Trial status could not be loaded.");
        return data;
      })
      .then((data) => { if (active) setState(data); })
      .catch((error: unknown) => { if (active) setMessage(error instanceof Error ? error.message : "Trial status could not be loaded."); });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (!activeSession) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [activeSession]);

  const rates = useMemo(() => trialErrorRates(state?.evaluation_samples ?? [], 10), [state?.evaluation_samples]);
  const newest = state?.samples?.[0] ?? null;
  const saveScan = useCallback(async (body: ScanBody) => {
    if (!activeSession) return;
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/student/wifi-trial", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "scan", session_id: activeSession.id, actual_location: location, ...body }),
      });
      const result = await response.json() as { message?: string; sample?: Sample; evaluation?: { reason: string; classification: string; similarity: number | null; sharedApGroupCount: number }; attendance_changed?: boolean };
      if (!response.ok) setMessage(result.message ?? "Trial scan was not saved.");
      else {
        setMessage(`Saved labeled scan · ${result.evaluation?.classification ?? result.sample?.classification} · ${result.evaluation?.reason ?? "classified"}. Attendance was not changed.`);
        await refresh();
      }
    } catch { setMessage("Could not reach the server. The scan was not saved."); }
    finally { setBusy(false); }
  }, [activeSession, location, refresh]);

  const doNativeScan = useCallback(async () => {
    if (document.visibilityState !== "visible") return;
    setBusy(true);
    setMessage("Scanning nearby Wi-Fi. Android may return cached results if scan throttling is active.");
    try {
      const result = await nativeWifiScan();
      if (!result) { setManualOpen(true); setMessage("Native scanning is unavailable here. Enter a real scan below; no sample has been fabricated."); return; }
      if (result.measurements.length === 0) { setMessage(nativeStatus(result.status)); return; }
      const body: ScanBody = {
        source: "android_scan", captured_at: new Date(result.captured_at).toISOString(),
        scan_freshness_ms: result.scan_freshness_ms,
        connected_ssid: result.connected_ssid, connected_bssid: result.connected_bssid,
        wifi_connection_status: result.wifi_connection_status,
        measurements: result.measurements.map(({ bssid, signal_dbm, frequency_band, frequency_mhz }) => ({ bssid, signal_dbm, frequency_band, frequency_mhz })),
      };
      await saveScan(body);
      if (result.status !== "fresh") setMessage(`${nativeStatus(result.status)} Latest scan data was saved with its measured age; stale data classifies as uncertain.`);
    } catch { setMessage("Wi-Fi scan failed. Check the Android permission and device Wi-Fi settings, or enter a scan manually."); }
    finally { setBusy(false); }
  }, [saveScan]);

  useEffect(() => {
    if (!autoScan || !activeSession) return;
    const run = () => { if (document.visibilityState === "visible") void doNativeScan(); };
    const timer = window.setInterval(run, Math.max(30, Math.min(300, intervalSeconds)) * 1000);
    const onVisibility = () => { if (document.visibilityState === "visible") run(); };
    document.addEventListener("visibilitychange", onVisibility);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", onVisibility); };
  }, [autoScan, activeSession, doNativeScan, intervalSeconds]);

  async function post(action: "consent" | "revoke_consent" | "start" | "end") {
    if (!state?.active_session && action === "end") return;
    setBusy(true); setMessage("");
    try {
      const response = await fetch("/api/student/wifi-trial", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(action === "start" ? { action, device_category: deviceCategory } : action === "end" ? { action, session_id: activeSession?.id } : { action }),
      });
      const result = await response.json() as { message?: string };
      if (!response.ok) setMessage(result.message ?? "Request refused.");
      else { setMessage(action === "consent" ? "Consent recorded. You can start a trial session." : action === "revoke_consent" ? "Consent withdrawn; the active trial session ended." : action === "start" ? "Trial session started." : "Trial session ended."); setAutoScan(false); await refresh(); }
    } catch { setMessage("Could not reach the server."); }
    finally { setBusy(false); }
  }

  async function submitManual(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      const parsed = JSON.parse(manualJson) as unknown;
      if (!Array.isArray(parsed)) throw new Error("array");
      const date = new Date(manualCapturedAt);
      if (!Number.isFinite(date.getTime())) throw new Error("time");
      await saveScan({
        source: "manual_entry", captured_at: date.toISOString(), scan_freshness_ms: null,
        connected_ssid: manualConnectedSsid.trim() || null, connected_bssid: manualConnectedBssid.trim() || null,
        wifi_connection_status: manualConnectionStatus,
        measurements: parsed as ScanBody["measurements"],
      });
    } catch { setMessage("Enter a valid JSON array of measured readings and the actual scan time. No sample was saved."); }
  }

  if (state && !state.enabled) return <TrialShell><h1 className="text-headline-lg">Wi-Fi fingerprint trial</h1><p className="text-body-md text-on-surface-variant">Trial mode is currently disabled. No Wi-Fi scans are collected.</p></TrialShell>;
  if (!state) return <TrialShell><p role="status">Loading trial access…</p></TrialShell>;
  if (!state.authorized) return <TrialShell><h1 className="text-headline-lg">Wi-Fi fingerprint trial</h1><p className="text-body-md text-on-surface-variant">This account is not authorized for the trial. Ask a network administrator to authorize your student account.</p></TrialShell>;
  if (!state.consented) return <TrialShell>
    <h1 className="text-headline-lg">Wi-Fi fingerprint trial</h1>
    <section className="rounded-card border border-hairline bg-surface p-md">
      <h2 className="text-headline-sm">Before you consent</h2>
      <ul className="mt-sm list-disc pl-lg text-body-md text-on-surface-variant">
        <li>The trial stores nearby BSSIDs, signal strength, frequency band, scan time, connection BSSID/SSID when available, your selected actual location, and your device category.</li>
        <li>Scans are used only to compare Wi-Fi fingerprints and evaluate trial errors. They do not create, change, pause, or verify attendance.</li>
        <li>Android scans require foreground location and nearby Wi-Fi permissions. You can enter scan readings manually and withdraw consent at any time; withdrawal stops future scans, while previously saved trial records remain available to authorized trial staff until removed.</li>
        <li>Similarity scores are experimental, not probabilities. Only 7th-floor classroom reference scans were supplied; corridor and other-floor profiles will be learned only from real labeled tests.</li>
      </ul>
      <label className="mt-md flex items-start gap-sm text-body-md"><input type="checkbox" required id="trial-consent-checkbox" /><span>I have read this notice and consent to collect and save my trial Wi-Fi scans.</span></label>
      <button disabled={busy} onClick={() => { const check = document.getElementById("trial-consent-checkbox") as HTMLInputElement | null; if (check?.checked) void post("consent"); else setMessage("Check the consent box first."); }} className="mt-md h-12 rounded-control bg-primary px-md text-on-primary">Give consent and continue</button>
    </section>
    {message && <p role="status">{message}</p>}
  </TrialShell>;

  const elapsed = activeSession ? formatDuration(now - Date.parse(activeSession.started_at)) : "00:00:00";
  return <TrialShell>
    <header><h1 className="text-headline-lg">Wi-Fi fingerprint trial</h1><p className="text-body-md text-on-surface-variant">Isolated, consent-based measurement mode. Attendance is never modified.</p></header>
    <section className="rounded-card border border-hairline bg-surface p-md">
      <h2 className="text-headline-sm">Trial session</h2>
      {!activeSession ? <div className="mt-sm flex flex-col gap-sm">
        <label className="text-body-sm" htmlFor="trial-device-category">Device category, not a serial number or account identifier</label>
        <input id="trial-device-category" className={inputClass} maxLength={80} value={deviceCategory} onChange={(event) => setDeviceCategory(event.target.value)} />
        <button disabled={busy || !deviceCategory.trim()} onClick={() => void post("start")} className="h-12 w-fit rounded-control bg-primary px-md text-on-primary">Start trial session</button>
      </div> : <div className="mt-sm flex flex-wrap items-center gap-md">
        <span>Running · {elapsed}</span><span>{activeSession.device_category}</span>
        <button disabled={busy} onClick={() => void post("end")} className="h-11 rounded-control border border-hairline px-md">End session</button>
      </div>}
      <button disabled={busy} onClick={() => void post("revoke_consent")} className="mt-md rounded-control border border-hairline px-sm py-xs text-body-sm">Withdraw consent and end session</button>
    </section>

    {activeSession && <section className="rounded-card border border-hairline bg-surface p-md">
      <h2 className="text-headline-sm">Live scan</h2>
      <div className="mt-sm grid gap-sm sm:grid-cols-2">
        <label className="flex flex-col gap-xs text-body-sm">Your actual location
          <select className={inputClass} value={location} onChange={(event) => setLocation(event.target.value as TrialLocation)}>{locations.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select>
        </label>
        <label className="flex flex-col gap-xs text-body-sm">Foreground scan interval, seconds
          <input className={inputClass} type="number" min={30} max={300} step={15} value={intervalSeconds} onChange={(event) => setIntervalSeconds(Math.max(30, Math.min(300, Number(event.target.value) || 30)))} />
        </label>
      </div>
      <p className="mt-sm text-body-sm text-on-surface-variant">Android throttles scans; this interval only sets the request rate while this page is visible. A cached or stale scan is marked and cannot count as a confident match. iOS/browser builds use manual entry.</p>
      <div className="mt-md flex flex-wrap gap-sm">
        <button disabled={busy} onClick={() => void doNativeScan()} className="h-12 rounded-control bg-primary px-md text-on-primary">Scan now (Android)</button>
        <button disabled={busy || !activeSession} onClick={() => setAutoScan((value) => !value)} className="h-12 rounded-control border border-hairline px-md">{autoScan ? "Stop foreground scanning" : "Start foreground scanning"}</button>
        <button onClick={() => { setManualCapturedAt(toLocalInput(new Date())); setManualOpen((value) => !value); }} className="h-12 rounded-control border border-hairline px-md">{manualOpen ? "Hide manual entry" : "Enter scan manually"}</button>
      </div>
      {manualOpen && <form onSubmit={submitManual} className="mt-md flex flex-col gap-sm border-t border-hairline pt-md">
        <p className="text-body-sm text-on-surface-variant">Use real readings from a scan. Manual scan age is unknown and shown as unmeasured; enter when the scan was actually taken.</p>
        <label className="text-body-sm" htmlFor="manual-captured-at">Actual scan time</label><input id="manual-captured-at" className={inputClass} type="datetime-local" value={manualCapturedAt} onChange={(event) => setManualCapturedAt(event.target.value)} required />
        <input className={inputClass} value={manualConnectedSsid} onChange={(event) => setManualConnectedSsid(event.target.value)} placeholder="Connected SSID (optional)" />
        <input className={inputClass} value={manualConnectedBssid} onChange={(event) => setManualConnectedBssid(event.target.value)} placeholder="Connected BSSID (optional)" />
        <label className="text-body-sm" htmlFor="manual-wifi-status">Wi-Fi connection status</label><select id="manual-wifi-status" className={inputClass} value={manualConnectionStatus} onChange={(event) => setManualConnectionStatus(event.target.value as typeof manualConnectionStatus)}><option value="unknown">Unknown</option><option value="connected">Connected</option><option value="disconnected">Disconnected</option></select>
        <textarea className="min-h-36 rounded-control border border-hairline bg-surface px-md py-sm font-mono text-body-sm" value={manualJson} onChange={(event) => setManualJson(event.target.value)} placeholder={'[{"bssid":"5c:83:6c:50:ea:a0","signal_dbm":-60,"frequency_band":"2.4GHz"}]'} required />
        <button disabled={busy} className="h-12 w-fit rounded-control border border-hairline px-md">Save labeled manual scan</button>
      </form>}
    </section>}

    {message && <p role="status" className="rounded-control border border-hairline bg-surface px-md py-sm text-body-sm">{message}</p>}
    {newest && <section className="rounded-card border border-hairline bg-surface p-md">
      <h2 className="text-headline-sm">Latest classification</h2>
      <p className="mt-sm text-title-lg">{newest.classification} · {locationName(newest.predicted_location)}</p>
      <p className="text-body-sm text-on-surface-variant">Similarity {newest.similarity_score == null ? "—" : `${(newest.similarity_score * 100).toFixed(0)}% experimental`} · actual: {locationName(newest.actual_location)} · {newest.scan_freshness_ms == null ? "scan age unmeasured" : `${(newest.scan_freshness_ms / 1000).toFixed(1)}s scan age`}</p>
      <p className="mt-sm text-body-sm">Wi-Fi: {newest.wifi_connection_status} · SSID: {newest.connected_ssid ?? "unknown"} · connected BSSID: {newest.connected_bssid ?? "unknown"} · {newest.measurements.length} detected BSSIDs</p>
      <ul className="mt-sm max-h-64 overflow-auto border-t border-hairline pt-sm">{newest.measurements.map((measurement) => <li key={measurement.bssid} className="flex justify-between gap-sm py-xs font-mono text-body-sm"><span>{measurement.bssid} · {measurement.frequency_band ?? "band unknown"}</span><span>{measurement.signal_dbm} dBm</span></li>)}</ul>
    </section>}

    <section className="rounded-card border border-hairline bg-surface p-md">
      <h2 className="text-headline-sm">Labeled trial results</h2>
      <p className="text-body-sm text-on-surface-variant">False acceptance/rejection rates appear after at least 10 labeled positive and 10 labeled negative trial scans. They describe these test scans only, not calibrated production performance.</p>
      <div className="mt-sm grid gap-sm sm:grid-cols-2">
        <Rate label="False acceptance" value={rates.falseAcceptanceRate} n={rates.negativeSamples} />
        <Rate label="False rejection" value={rates.falseRejectionRate} n={rates.positiveSamples} />
      </div>
      <h3 className="mt-md text-title-md">Classification history</h3>
      {!state.samples?.length ? <p className="mt-sm text-body-sm text-on-surface-variant">No trial scans saved yet.</p> : <ul className="mt-sm flex flex-col gap-sm">{state.samples.map((sample) => <li key={sample.id} className="border-t border-hairline pt-sm text-body-sm"><span className="font-medium">{sample.classification}</span> · actual {locationName(sample.actual_location)} · predicted {locationName(sample.predicted_location)} · {formatTimestamp(sample.created_at)} · {sample.sample_source === "android_scan" ? "real Android scan" : "manual entry"}</li>)}</ul>}
    </section>
  </TrialShell>;
}

function Rate({ label, value, n }: { label: string; value: number | null; n: number }) {
  return <p className="text-body-md">{label}: <strong>{value == null ? "not enough samples" : `${(value * 100).toFixed(1)}%`}</strong> <span className="text-body-sm text-on-surface-variant">({n} labeled)</span></p>;
}

function TrialShell({ children }: { children: React.ReactNode }) {
  return <div className="flex flex-col gap-lg">{children}</div>;
}

function nativeStatus(status: WifiScanResult["status"]): string {
  switch (status) {
    case "permission_denied": return "Wi-Fi scan permission was denied.";
    case "wifi_disabled": return "Wi-Fi is disabled on this device.";
    case "location_services_disabled": return "Enable Android location services to allow Wi-Fi scan results.";
    case "throttled_or_unavailable": case "throttled_or_stale": case "timeout_cached": return "Android returned throttled or cached scan data.";
    case "wifi_unavailable": return "Wi-Fi scanning is unavailable on this device.";
    case "scan_unavailable": return "Android could not start a Wi-Fi scan.";
    case "fresh": return "Fresh scan completed.";
  }
}

function formatDuration(milliseconds: number): string {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  return [Math.floor(seconds / 3600), Math.floor((seconds % 3600) / 60), seconds % 60].map((n) => n.toString().padStart(2, "0")).join(":");
}

function toLocalInput(date: Date): string {
  const shifted = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return shifted.toISOString().slice(0, 16);
}
