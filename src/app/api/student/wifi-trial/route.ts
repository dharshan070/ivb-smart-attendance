import { z } from "zod";

import { requireStudent } from "@/lib/auth/context";
import { fail, json, readBody, route } from "@/lib/http";
import { classifyTrialFingerprint, TRIAL_LOCATIONS, type TrialMeasurement, type TrialReference } from "@/lib/wifi-trial/fingerprint";
import { serviceClient } from "@/lib/supabase/service";

export const dynamic = "force-dynamic";
const CONSENT_VERSION = "wifi-fingerprint-trial-v1";
const Measurement = z.object({
  bssid: z.string().regex(/^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/i),
  ap_id: z.string().max(32).optional(),
  frequency_band: z.enum(["2.4GHz", "5GHz", "6GHz", "unknown"]).default("unknown"),
  frequency_mhz: z.number().int().positive().nullable().optional(),
  channel: z.number().int().positive().nullable().optional(),
  signal_dbm: z.number().int().min(-120).max(0),
});
const Post = z.discriminatedUnion("action", [
  z.object({ action: z.literal("consent") }),
  z.object({ action: z.literal("revoke_consent") }),
  z.object({ action: z.literal("start"), device_category: z.string().trim().min(1).max(80) }),
  z.object({ action: z.literal("end"), session_id: z.string().uuid() }),
  z.object({
    action: z.literal("scan"), session_id: z.string().uuid(), actual_location: z.enum(TRIAL_LOCATIONS),
    source: z.enum(["android_scan", "manual_entry"]), captured_at: z.string().datetime({ offset: true }),
    scan_freshness_ms: z.number().int().min(0).max(3_600_000).nullable().optional(),
    connected_ssid: z.string().max(128).nullable().optional(),
    connected_bssid: z.string().regex(/^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/i).nullable().optional(),
    wifi_connection_status: z.enum(["connected", "disconnected", "unknown"]).default("unknown"),
    measurements: z.array(Measurement).min(1).max(64),
  }),
]);

function asMeasurements(value: unknown): TrialMeasurement[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const parsed = Measurement.safeParse(item);
    if (!parsed.success) return [];
    return [{ bssid: parsed.data.bssid, apId: parsed.data.ap_id ?? null,
      frequencyBand: parsed.data.frequency_band, frequencyMhz: parsed.data.frequency_mhz,
      signalDbm: parsed.data.signal_dbm }];
  });
}

export const GET = route(async () => {
  const student = await requireStudent();
  if (process.env.IVB_WIFI_FINGERPRINT_TRIAL_ENABLED !== "true") return json({ enabled: false });
  const client = serviceClient();
  const { data: authorization, error: authorizationError } = await client.from("wifi_trial_authorizations")
    .select("authorized_at,consented_at,consent_version,revoked_at")
    .eq("student_id", student.studentId).maybeSingle();
  if (authorizationError) return fail(503, "TRIAL_SCHEMA_UNAVAILABLE", "Wi-Fi trial storage is not installed.");
  const authorized = Boolean(authorization && !authorization.revoked_at);
  const consented = authorized && Boolean(authorization?.consented_at && authorization?.consent_version === CONSENT_VERSION);
  if (!authorized || !consented) {
    return json({
      enabled: true, authorized, consented, authorized_at: authorization?.authorized_at ?? null,
      active_session: null, samples: [], evaluation_samples: [], server_time: new Date().toISOString(),
    });
  }
  const [activeSession, ownSamples, evaluationSamples] = await Promise.all([
    client.from("wifi_trial_sessions").select("id,device_category,started_at").eq("student_id", student.studentId).is("ended_at", null).maybeSingle(),
    client.from("wifi_trial_samples").select("id,actual_location,sample_source,captured_at,scan_freshness_ms,connected_ssid,connected_bssid,wifi_connection_status,measurements,classification,similarity_score,predicted_location,device_category,created_at").eq("tester_id", student.studentId).order("created_at", { ascending: false }).limit(50),
    client.from("wifi_trial_samples").select("actual_location,classification").neq("sample_source", "provided_baseline").limit(2000),
  ]);
  const error = activeSession.error ?? ownSamples.error ?? evaluationSamples.error;
  if (error) return fail(503, "TRIAL_DATA_UNAVAILABLE", "Wi-Fi trial data could not be loaded.");
  return json({
    enabled: true, authorized, consented, authorized_at: authorization?.authorized_at ?? null,
    active_session: activeSession.data,
    samples: ownSamples.data ?? [],
    evaluation_samples: (evaluationSamples.data ?? []).map((row) => ({ actualLocation: row.actual_location as TrialReference["actualLocation"], classification: row.classification })),
    server_time: new Date().toISOString(),
  });
});

export const POST = route(async (request: Request) => {
  const student = await requireStudent();
  if (process.env.IVB_WIFI_FINGERPRINT_TRIAL_ENABLED !== "true") return fail(404, "TRIAL_DISABLED", "The Wi-Fi fingerprinting trial is not enabled.");
  const body = await readBody(request, Post);
  const client = serviceClient();
  const { data: authorization, error: authorizationError } = await client.from("wifi_trial_authorizations")
    .select("student_id,consented_at,consent_version,revoked_at")
    .eq("student_id", student.studentId).maybeSingle();
  if (authorizationError) return fail(503, "TRIAL_SCHEMA_UNAVAILABLE", "Wi-Fi trial storage is not installed.");
  if (!authorization || authorization.revoked_at) return fail(403, "TRIAL_NOT_AUTHORIZED", "A staff member must authorize your account for the trial.");

  if (body.action === "consent") {
    const { error } = await client.from("wifi_trial_authorizations").update({ consented_at: new Date().toISOString(), consent_version: CONSENT_VERSION })
      .eq("student_id", student.studentId).is("revoked_at", null);
    if (error) return fail(503, "TRIAL_CONSENT_FAILED", "Your trial consent could not be saved.");
    return json({ consented: true, consent_version: CONSENT_VERSION });
  }
  if (body.action === "revoke_consent") {
    const now = new Date().toISOString();
    const [consent, session] = await Promise.all([
      client.from("wifi_trial_authorizations").update({ consented_at: null, consent_version: null }).eq("student_id", student.studentId).is("revoked_at", null),
      client.from("wifi_trial_sessions").update({ ended_at: now }).eq("student_id", student.studentId).is("ended_at", null),
    ]);
    if (consent.error || session.error) return fail(503, "TRIAL_WITHDRAWAL_FAILED", "Trial consent could not be withdrawn.");
    return json({ consented: false, session_ended: true });
  }
  if (!authorization.consented_at || authorization.consent_version !== CONSENT_VERSION) return fail(403, "TRIAL_CONSENT_REQUIRED", "Review and accept the trial notice before collecting Wi-Fi data.");

  if (body.action === "start") {
    const { data, error } = await client.from("wifi_trial_sessions").insert({ student_id: student.studentId, device_category: body.device_category }).select("id,device_category,started_at").single();
    if (error?.code === "23505") return fail(409, "TRIAL_SESSION_ACTIVE", "End your current trial session before starting another.");
    if (error || !data) return fail(503, "TRIAL_SESSION_FAILED", "The trial session could not be started.");
    return json({ active_session: data }, { status: 201 });
  }
  if (body.action === "end") {
    const { data, error } = await client.from("wifi_trial_sessions").update({ ended_at: new Date().toISOString() })
      .eq("id", body.session_id).eq("student_id", student.studentId).is("ended_at", null).select("id").maybeSingle();
    if (error) return fail(503, "TRIAL_SESSION_END_FAILED", "The trial session could not be ended.");
    if (!data) return fail(404, "TRIAL_SESSION_NOT_FOUND", "Active trial session not found.");
    return json({ ended: true });
  }

  const { data: session, error: sessionError } = await client.from("wifi_trial_sessions").select("id,device_category")
    .eq("id", body.session_id).eq("student_id", student.studentId).is("ended_at", null).maybeSingle();
  if (sessionError) return fail(503, "TRIAL_SESSION_UNAVAILABLE", "Trial session could not be verified.");
  if (!session) return fail(403, "TRIAL_SESSION_NOT_ACTIVE", "Start an authorized trial session before saving scans.");

  const measurements = body.measurements.map((item) => ({
    bssid: item.bssid.toLowerCase(), ap_id: item.ap_id ?? null,
    frequency_band: item.frequency_band, frequency_mhz: item.frequency_mhz ?? null,
    channel: item.channel ?? null, signal_dbm: item.signal_dbm,
  }));
  const { data: storedReferences, error: refError } = await client.from("wifi_trial_samples")
    .select("actual_location,measurements").limit(500);
  if (refError) return fail(503, "TRIAL_REFERENCES_UNAVAILABLE", "Trial fingerprint references could not be loaded.");
  const apGroups = new Map<string, string>();
  const references: TrialReference[] = (storedReferences ?? []).flatMap((row) => {
    const rows = asMeasurements(row.measurements);
    for (const row of rows) if (row.apId) apGroups.set(row.bssid.toLowerCase(), row.apId);
    return rows.length ? [{ actualLocation: row.actual_location as TrialReference["actualLocation"], measurements: rows }] : [];
  });
  for (const row of measurements) row.ap_id = row.ap_id ?? apGroups.get(row.bssid) ?? null;
  const result = classifyTrialFingerprint({
    observations: measurements.map((row) => ({ bssid: row.bssid, apId: row.ap_id, frequencyBand: row.frequency_band, frequencyMhz: row.frequency_mhz, signalDbm: row.signal_dbm })),
    references, capturedAt: body.captured_at,
  });
  const freshnessAge = body.scan_freshness_ms == null ? null : Math.max(body.scan_freshness_ms, Math.max(0, Date.now() - Date.parse(body.captured_at)));
  const { data, error } = await client.from("wifi_trial_samples").insert({
    session_id: session.id, tester_id: student.studentId, actual_location: body.actual_location,
    sample_source: body.source, captured_at: body.captured_at, scan_freshness_ms: freshnessAge,
    connected_ssid: body.connected_ssid ?? null, connected_bssid: body.connected_bssid?.toLowerCase() ?? null,
    wifi_connection_status: body.wifi_connection_status,
    device_category: session.device_category, measurements, classification: result.classification,
    similarity_score: result.similarity, predicted_location: result.predictedLocation,
  }).select("id,actual_location,sample_source,captured_at,scan_freshness_ms,connected_ssid,connected_bssid,wifi_connection_status,measurements,classification,similarity_score,predicted_location,device_category,created_at").single();
  if (error || !data) return fail(503, "TRIAL_SAMPLE_SAVE_FAILED", "The labeled trial scan could not be saved.");
  return json({ sample: data, evaluation: result, simulated: false, attendance_changed: false }, { status: 201 });
});
