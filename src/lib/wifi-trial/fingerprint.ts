export const TRIAL_LOCATIONS = [
  "7TH_CLASSROOM", "7TH_CORRIDOR", "3RD_FLOOR", "2ND_FLOOR", "1ST_FLOOR", "GROUND_FLOOR", "PARKING", "OTHER",
] as const;
export type TrialLocation = (typeof TRIAL_LOCATIONS)[number];

export interface TrialMeasurement {
  bssid: string;
  apId?: string | null;
  frequencyBand: "2.4GHz" | "5GHz" | "6GHz" | "unknown";
  frequencyMhz?: number | null;
  signalDbm: number;
}

export interface TrialReference {
  actualLocation: TrialLocation;
  measurements: TrialMeasurement[];
}

export interface TrialClassification {
  classification: "MATCH" | "MISMATCH" | "UNCERTAIN";
  predictedLocation: TrialLocation | null;
  similarity: number | null;
  sharedBssidCount: number;
  sharedApGroupCount: number;
  bssidOverlap: number;
  reason: "MATCHED_CLASSROOM_PROFILE" | "MATCHED_OTHER_LOCATION" | "WEAK_SIMILARITY" | "INSUFFICIENT_AP_GROUPS" | "LOW_OVERLAP" | "AMBIGUOUS_LOCATION" | "NO_REFERENCE" | "STALE_SCAN";
  scanAgeMs: number | null;
}

const CLASSROOM = "7TH_CLASSROOM";

/** Experimental similarity only; these values are not calibrated probabilities. */
export function classifyTrialFingerprint(input: {
  observations: TrialMeasurement[];
  references: TrialReference[];
  capturedAt?: string | null;
  now?: number;
  maxScanAgeMs?: number;
  minimumApGroups?: number;
  matchThreshold?: number;
  mismatchThreshold?: number;
  minLocationMargin?: number;
}): TrialClassification {
  const now = input.now ?? Date.now();
  const maxAge = input.maxScanAgeMs ?? 120_000;
  const capturedAtMs = input.capturedAt ? Date.parse(input.capturedAt) : Number.NaN;
  const scanAgeMs = Number.isFinite(capturedAtMs) ? Math.max(0, now - capturedAtMs) : null;
  const empty = (reason: TrialClassification["reason"]): TrialClassification => ({
    classification: "UNCERTAIN", predictedLocation: null, similarity: null,
    sharedBssidCount: 0, sharedApGroupCount: 0, bssidOverlap: 0, reason, scanAgeMs,
  });
  if (input.capturedAt && (!Number.isFinite(capturedAtMs) || capturedAtMs > now + 30_000 || now - capturedAtMs > maxAge)) return empty("STALE_SCAN");
  if (!input.references.length) return empty("NO_REFERENCE");

  const observed = normalizeMeasurements(input.observations);
  const locations = new Map<TrialLocation, TrialMeasurement[]>();
  for (const reference of input.references) {
    const rows = locations.get(reference.actualLocation) ?? [];
    rows.push(...reference.measurements);
    locations.set(reference.actualLocation, rows);
  }
  const candidates = [...locations.entries()].map(([location, rows]) => {
    const reference = normalizeMeasurements(rows);
    const shared = [...observed.keys()].filter((bssid) => reference.has(bssid));
    const sharedGroups = new Set(shared.map((bssid) => groupFor(bssid, observed, reference)));
    const unionCount = new Set([...observed.keys(), ...reference.keys()]).size;
    const overlap = unionCount ? shared.length / unionCount : 0;
    const rssiAgreement = shared.length
      ? shared.reduce((sum, bssid) => sum + Math.max(0, 1 - Math.abs(observed.get(bssid)!.signalDbm - reference.get(bssid)!.signalDbm) / 40), 0) / shared.length
      : 0;
    const relativeAgreement = relativeSignalAgreement(shared, observed, reference);
    // BSSID coverage catches missing radios; RSSI deviation and rank patterns add
    // device-tolerant evidence without assuming channels, distances, or one AP.
    const similarity = 0.5 * overlap + 0.35 * rssiAgreement + 0.15 * relativeAgreement;
    return { location, similarity, shared: shared.length, groups: sharedGroups.size, overlap };
  }).sort((a, b) => b.similarity - a.similarity);

  const best = candidates[0];
  if (!best) return empty("NO_REFERENCE");
  const minimumGroups = input.minimumApGroups ?? 3;
  if (best.groups < minimumGroups) return { ...empty("INSUFFICIENT_AP_GROUPS"), predictedLocation: best.location, similarity: best.similarity, sharedBssidCount: best.shared, sharedApGroupCount: best.groups, bssidOverlap: best.overlap };
  if (best.overlap < 0.4) return { ...empty("LOW_OVERLAP"), predictedLocation: best.location, similarity: best.similarity, sharedBssidCount: best.shared, sharedApGroupCount: best.groups, bssidOverlap: best.overlap };

  const runnerUp = candidates.find((candidate) => candidate.location !== best.location);
  const margin = runnerUp ? best.similarity - runnerUp.similarity : 1;
  if (runnerUp && margin < (input.minLocationMargin ?? 0.08)) {
    return { ...empty("AMBIGUOUS_LOCATION"), predictedLocation: best.location, similarity: best.similarity, sharedBssidCount: best.shared, sharedApGroupCount: best.groups, bssidOverlap: best.overlap };
  }

  const matchThreshold = input.matchThreshold ?? 0.78;
  if (best.location === CLASSROOM && best.similarity >= matchThreshold) {
    return { classification: "MATCH", predictedLocation: best.location, similarity: best.similarity,
      sharedBssidCount: best.shared, sharedApGroupCount: best.groups, bssidOverlap: best.overlap,
      reason: "MATCHED_CLASSROOM_PROFILE", scanAgeMs };
  }
  if (best.location !== CLASSROOM && best.similarity >= (input.mismatchThreshold ?? 0.68)) {
    return { classification: "MISMATCH", predictedLocation: best.location, similarity: best.similarity,
      sharedBssidCount: best.shared, sharedApGroupCount: best.groups, bssidOverlap: best.overlap,
      reason: "MATCHED_OTHER_LOCATION", scanAgeMs };
  }
  if (best.location === CLASSROOM && best.similarity < 0.48) {
    return { classification: "MISMATCH", predictedLocation: null, similarity: best.similarity,
      sharedBssidCount: best.shared, sharedApGroupCount: best.groups, bssidOverlap: best.overlap,
      reason: "WEAK_SIMILARITY", scanAgeMs };
  }
  return { ...empty("WEAK_SIMILARITY"), predictedLocation: best.location, similarity: best.similarity,
    sharedBssidCount: best.shared, sharedApGroupCount: best.groups, bssidOverlap: best.overlap };
}

export function trialErrorRates(samples: Array<{ actualLocation: TrialLocation; classification: string }>, minimumSamples = 10) {
  const positives = samples.filter((sample) => sample.actualLocation === CLASSROOM);
  const negatives = samples.filter((sample) => sample.actualLocation !== CLASSROOM);
  return {
    falseAcceptanceRate: negatives.length >= minimumSamples
      ? negatives.filter((sample) => sample.classification === "MATCH").length / negatives.length : null,
    falseRejectionRate: positives.length >= minimumSamples
      ? positives.filter((sample) => sample.classification !== "MATCH").length / positives.length : null,
    positiveSamples: positives.length,
    negativeSamples: negatives.length,
    minimumSamples,
  };
}

function normalizeMeasurements(rows: TrialMeasurement[]): Map<string, TrialMeasurement> {
  const byBssid = new Map<string, TrialMeasurement[]>();
  for (const row of rows) {
    const bssid = row.bssid.trim().toLowerCase().replace(/-/g, ":");
    if (!/^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(bssid) || !Number.isInteger(row.signalDbm) || row.signalDbm < -120 || row.signalDbm > 0) continue;
    const values = byBssid.get(bssid) ?? [];
    values.push({ ...row, bssid });
    byBssid.set(bssid, values);
  }
  return new Map([...byBssid].map(([bssid, values]) => [bssid, {
    ...values[0], signalDbm: Math.round(values.reduce((sum, value) => sum + value.signalDbm, 0) / values.length),
  }]));
}

function groupFor(bssid: string, observed: Map<string, TrialMeasurement>, reference: Map<string, TrialMeasurement>): string {
  return observed.get(bssid)?.apId || reference.get(bssid)?.apId || bssid;
}

function relativeSignalAgreement(shared: string[], observed: Map<string, TrialMeasurement>, reference: Map<string, TrialMeasurement>): number {
  const sharedGroups = new Map<string, { observed: number[]; reference: number[] }>();
  for (const bssid of shared) {
    const group = groupFor(bssid, observed, reference);
    const row = sharedGroups.get(group) ?? { observed: [], reference: [] };
    row.observed.push(observed.get(bssid)!.signalDbm);
    row.reference.push(reference.get(bssid)!.signalDbm);
    sharedGroups.set(group, row);
  }
  const values = [...sharedGroups.values()].map((row) => ({
    observed: row.observed.reduce((a, b) => a + b, 0) / row.observed.length,
    reference: row.reference.reduce((a, b) => a + b, 0) / row.reference.length,
  }));
  let agreement = 0; let comparisons = 0;
  for (let left = 0; left < values.length; left++) for (let right = left + 1; right < values.length; right++) {
    const observedOrder = Math.sign(values[left].observed - values[right].observed);
    const referenceOrder = Math.sign(values[left].reference - values[right].reference);
    agreement += observedOrder === referenceOrder ? 1 : 0;
    comparisons++;
  }
  return comparisons ? agreement / comparisons : 0.5;
}
