import { describe, expect, it } from "vitest";
import { classifyTrialFingerprint, trialErrorRates, type TrialMeasurement, type TrialReference } from "@/lib/wifi-trial/fingerprint";

const sample = (offset = 0): TrialMeasurement[] => Array.from({ length: 4 }, (_, index) => ({
  bssid: `5c:83:6c:50:ea:${(0xa0 + index).toString(16)}`,
  apId: `AP0${index + 1}`,
  frequencyBand: index % 2 ? "5GHz" : "2.4GHz",
  signalDbm: -50 - index * 5 + offset,
}));
const refs: TrialReference[] = [
  { actualLocation: "7TH_CLASSROOM", measurements: sample() },
  { actualLocation: "PARKING", measurements: sample(-35) },
];
const capturedAt = "2026-12-11T10:00:00.000Z";
const now = Date.parse(capturedAt);

describe("Wi-Fi trial fingerprint", () => {
  it("matches the classroom profile using multiple AP groups", () => {
    const result = classifyTrialFingerprint({ observations: sample(1), references: refs, capturedAt, now });
    expect(result.classification).toBe("MATCH");
    expect(result.predictedLocation).toBe("7TH_CLASSROOM");
    expect(result.similarity).toBeGreaterThan(0.9);
  });

  it("mismatches a sufficiently supported known exclusion location", () => {
    const result = classifyTrialFingerprint({ observations: sample(-34), references: refs, capturedAt, now });
    expect(result.classification).toBe("MISMATCH");
    expect(result.predictedLocation).toBe("PARKING");
  });

  it("does not claim a match with too few AP groups or stale readings", () => {
    const fewAps = classifyTrialFingerprint({ observations: sample().slice(0, 2), references: refs, capturedAt, now });
    const stale = classifyTrialFingerprint({ observations: sample(), references: refs, capturedAt, now: now + 121_000 });
    expect(fewAps.classification).toBe("UNCERTAIN");
    expect(fewAps.reason).toBe("INSUFFICIENT_AP_GROUPS");
    expect(stale.classification).toBe("UNCERTAIN");
    expect(stale.reason).toBe("STALE_SCAN");
  });

  it("marks equally plausible locations uncertain and does not estimate distance", () => {
    const result = classifyTrialFingerprint({ observations: sample(), references: [refs[0], { ...refs[0], actualLocation: "3RD_FLOOR" }], capturedAt, now });
    expect(result.classification).toBe("UNCERTAIN");
    expect(result.reason).toBe("AMBIGUOUS_LOCATION");
    expect(result).not.toHaveProperty("distanceMeters");
  });

  it("withholds error rates until enough labeled examples exist", () => {
    expect(trialErrorRates([{ actualLocation: "PARKING", classification: "MATCH" }]).falseAcceptanceRate).toBeNull();
    const set = Array.from({ length: 10 }, (_, i) => ({ actualLocation: i < 5 ? "7TH_CLASSROOM" as const : "PARKING" as const, classification: i < 5 ? "MATCH" : "MISMATCH" }));
    const rates = trialErrorRates(set, 5);
    expect(rates.falseAcceptanceRate).toBe(0);
    expect(rates.falseRejectionRate).toBe(0);
  });
});
