import { z } from "zod";

import { requireCapability } from "@/lib/auth/context";
import { CAPABILITIES } from "@/lib/auth/capabilities";
import { fail, json, readBody, route } from "@/lib/http";
import { classifyFingerprint, type WifiFingerprintSample } from "@/lib/presence/fingerprint";
import { serviceClient } from "@/lib/supabase/service";

export const dynamic = "force-dynamic";

const Measurement = z.object({
  bssid: z.string().regex(/^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/i),
  signal_dbm: z.number().int().min(-120).max(0),
  frequency_mhz: z.number().int().positive().optional(),
  channel: z.number().int().positive().optional(),
});
const RequestBody = z.object({
  zone_id: z.string().uuid().optional(),
  sample_source: z.enum(["manual", "controller", "phone"]),
  observation_captured_at: z.string().datetime({ offset: true }).optional(),
  observations: z.array(Measurement).min(2).max(64),
});
const StoredMeasurement = z.array(Measurement).min(2).max(64);

/** Classifies a supplied scan against stored calibration; deliberately has no writes. */
export const POST = route(async (request: Request) => {
  await requireCapability(CAPABILITIES.MANAGE_NETWORKS);
  const body = await readBody(request, RequestBody);
  const client = serviceClient();
  let query = client.from("wifi_fingerprint_samples")
    .select("zone_id,location_label,measurement_source,captured_at,measurements")
    .eq("measurement_source", body.sample_source)
    .order("captured_at", { ascending: false }).limit(500);
  if (body.zone_id) query = query.eq("zone_id", body.zone_id);
  const { data, error } = await query;
  if (error) return fail(503, "CALIBRATION_UNAVAILABLE", "Stored calibration samples could not be loaded.");

  const samples: WifiFingerprintSample[] = [];
  for (const row of data ?? []) {
    const measurements = StoredMeasurement.safeParse(row.measurements);
    if (!measurements.success) continue;
    samples.push({
      zoneId: row.zone_id,
      zoneLabel: row.zone_id,
      locationLabel: row.location_label,
      capturedAt: row.captured_at,
      source: row.measurement_source as WifiFingerprintSample["source"],
      measurements: measurements.data.map((m) => ({ bssid: m.bssid, signalDbm: m.signal_dbm, frequencyMhz: m.frequency_mhz, channel: m.channel })),
    });
  }
  const result = classifyFingerprint({
    observations: body.observations.map((m) => ({ bssid: m.bssid, signalDbm: m.signal_dbm, frequencyMhz: m.frequency_mhz, channel: m.channel })),
    samples,
    allowedSources: [body.sample_source],
    observationCapturedAt: body.observation_captured_at,
  });
  return json({ result, sample_count: samples.length, persisted: false, attendance_changed: false });
});
