/**
 * Explainable, vendor-neutral nearest-neighbour location matching.
 *
 * This module is pure and deliberately does not grant attendance. It classifies only
 * controller observations against manually collected fingerprints. Phone-side scans and
 * controller RSSI are not interchangeable, so callers must preserve the measurement source.
 */
export interface WifiMeasurement {
  bssid: string;
  signalDbm: number;
  frequencyMhz?: number | null;
  channel?: number | null;
}

export interface WifiFingerprintSample {
  zoneId: string;
  zoneLabel: string;
  locationLabel: string;
  capturedAt: string;
  source: "manual" | "controller" | "phone";
  measurements: WifiMeasurement[];
}

export interface FingerprintClassification {
  location: string | null;
  zoneId: string | null;
  confidence: number;
  supportingMeasurements: Array<{ bssid: string; observedDbm: number; sampleDbm: number }>;
  observationFreshnessSeconds: number;
  reason: "MATCHED" | "NO_SAMPLES" | "INSUFFICIENT_APS" | "STALE_OBSERVATION" | "STALE_CALIBRATION" | "INCOMPATIBLE_SAMPLES" | "LOW_CONFIDENCE" | "AMBIGUOUS_LOCATION";
}

export function classifyFingerprint(input: {
  observations: WifiMeasurement[];
  samples: WifiFingerprintSample[];
  now?: number;
  observationCapturedAt?: string;
  maxObservationAgeSeconds?: number;
  maxCalibrationAgeSeconds?: number;
  minSharedAccessPoints?: number;
  minConfidence?: number;
  minZoneScoreGap?: number;
  allowedSources?: WifiFingerprintSample["source"][];
}): FingerprintClassification {
  const now = input.now ?? Date.now();
  const maxObservationAge = input.maxObservationAgeSeconds ?? 90;
  const maxCalibrationAge = input.maxCalibrationAgeSeconds ?? 30 * 24 * 60 * 60;
  const minAps = input.minSharedAccessPoints ?? 2;
  const minConfidence = input.minConfidence ?? 0.72;
  const observations = new Map(input.observations.map((x) => [normalizeBssid(x.bssid), x.signalDbm]));
  const observationTime = input.observationCapturedAt ? Date.parse(input.observationCapturedAt) : now;
  const freshness = Number.isFinite(observationTime) ? Math.max(0, (now - observationTime) / 1000) : -1;
  const empty = (reason: FingerprintClassification["reason"]): FingerprintClassification => ({
    location: null, zoneId: null, confidence: 0, supportingMeasurements: [],
    observationFreshnessSeconds: freshness, reason,
  });
  if (input.observations.length === 0) return empty("INSUFFICIENT_APS");
  if (input.samples.length === 0) return empty("NO_SAMPLES");
  const allowedSources = input.allowedSources ?? ["controller"];
  const compatible = input.samples.filter((sample) => allowedSources.includes(sample.source));
  if (compatible.length === 0) return empty("INCOMPATIBLE_SAMPLES");
  if (!Number.isFinite(freshness) || freshness < 0 || freshness > maxObservationAge || observationTime > now + 30_000) return empty("STALE_OBSERVATION");
  const candidates = compatible.filter((sample) => {
    const t = Date.parse(sample.capturedAt);
    const age = (now - t) / 1000;
    return Number.isFinite(t) && age >= -30 && age <= maxCalibrationAge;
  });
  if (!candidates.length) return empty("STALE_CALIBRATION");

  let best: { sample: WifiFingerprintSample; score: number; support: FingerprintClassification["supportingMeasurements"] } | null = null;
  let runnerUpZone: { zoneId: string; score: number } | null = null;
  for (const sample of candidates) {
    const support: FingerprintClassification["supportingMeasurements"] = [];
    for (const measurement of sample.measurements) {
      const observed = observations.get(normalizeBssid(measurement.bssid));
      if (observed !== undefined) support.push({ bssid: normalizeBssid(measurement.bssid), observedDbm: observed, sampleDbm: measurement.signalDbm });
    }
    if (support.length < minAps) continue;
    // RSSI errors are noisy. A 12 dB scale avoids overreacting to small handset variation.
    const error = support.reduce((sum, x) => sum + Math.min(1, Math.abs(x.observedDbm - x.sampleDbm) / 12), 0) / support.length;
    const coverage = support.length / Math.max(1, sample.measurements.length);
    const score = Math.max(0, 1 - error) * Math.min(1, coverage);
    if (!best || score > best.score) {
      if (best && best.sample.zoneId !== sample.zoneId && (!runnerUpZone || best.score > runnerUpZone.score)) {
        runnerUpZone = { zoneId: best.sample.zoneId, score: best.score };
      }
      best = { sample, score, support };
    } else if (best.sample.zoneId !== sample.zoneId && (!runnerUpZone || score > runnerUpZone.score)) {
      runnerUpZone = { zoneId: sample.zoneId, score };
    }
  }
  if (!best) return empty("INSUFFICIENT_APS");
  if (best.score < minConfidence) return { ...empty("LOW_CONFIDENCE"), confidence: best.score, supportingMeasurements: best.support };
  if (runnerUpZone && best.score - runnerUpZone.score < (input.minZoneScoreGap ?? 0.08)) {
    return { ...empty("AMBIGUOUS_LOCATION"), confidence: best.score, supportingMeasurements: best.support };
  }
  return { location: best.sample.locationLabel, zoneId: best.sample.zoneId, confidence: best.score,
    supportingMeasurements: best.support, observationFreshnessSeconds: freshness, reason: "MATCHED" };
}

function normalizeBssid(value: string): string {
  return value.trim().toLowerCase().replace(/-/g, ":");
}
