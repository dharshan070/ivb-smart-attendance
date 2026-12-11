import { describe, expect, it } from "vitest";

import { classifyFingerprint, type WifiFingerprintSample } from "@/lib/presence/fingerprint";

const now = Date.parse("2026-12-06T12:00:00.000Z");
const sample: WifiFingerprintSample = {
  zoneId: "room-a", zoneLabel: "Classroom", locationLabel: "Room A", source: "manual",
  capturedAt: new Date(now - 30_000).toISOString(),
  measurements: [
    { bssid: "AA:AA:AA:AA:AA:01", signalDbm: -45 },
    { bssid: "AA:AA:AA:AA:AA:02", signalDbm: -62 },
  ],
};

describe("classifyFingerprint", () => {
  it("matches multiple APs and normalizes BSSID case", () => {
    const result = classifyFingerprint({ now, allowedSources: ["manual"], samples: [sample], observations: [
      { bssid: "aa:aa:aa:aa:aa:01", signalDbm: -46 },
      { bssid: "AA:AA:AA:AA:AA:02", signalDbm: -61 },
    ] });
    expect(result.reason).toBe("MATCHED");
    expect(result.zoneId).toBe("room-a");
    expect(result.confidence).toBeGreaterThan(0.9);
  });

  it("refuses one-AP matches", () => {
    const result = classifyFingerprint({ now, allowedSources: ["manual"], samples: [sample], observations: [
      { bssid: "AA:AA:AA:AA:AA:01", signalDbm: -45 },
    ] });
    expect(result.reason).toBe("INSUFFICIENT_APS");
    expect(result.zoneId).toBeNull();
  });

  it("keeps recent calibration usable even when it is older than the observation freshness window", () => {
    const result = classifyFingerprint({ now, allowedSources: ["manual"], maxObservationAgeSeconds: 60, samples: [{
      ...sample, capturedAt: new Date(now - 2 * 24 * 60 * 60_000).toISOString(),
    }], observations: sample.measurements });
    expect(result.reason).toBe("MATCHED");
  });

  it("rejects stale scans and separately rejects expired calibration", () => {
    const staleObservation = classifyFingerprint({ now, allowedSources: ["manual"], maxObservationAgeSeconds: 60,
      observationCapturedAt: new Date(now - 120_000).toISOString(), samples: [sample], observations: sample.measurements });
    expect(staleObservation.reason).toBe("STALE_OBSERVATION");
    const staleCalibration = classifyFingerprint({ now, allowedSources: ["manual"], samples: [{
      ...sample, capturedAt: new Date(now - 31 * 24 * 60 * 60_000).toISOString(),
    }], observations: sample.measurements });
    expect(staleCalibration.reason).toBe("STALE_CALIBRATION");
  });

  it("does not treat phone samples as controller-compatible by default", () => {
    const result = classifyFingerprint({ now, samples: [{ ...sample, source: "phone" }], observations: sample.measurements });
    expect(result.reason).toBe("INCOMPATIBLE_SAMPLES");
  });

  it("reports uncertainty when another zone has an equally strong fingerprint", () => {
    const result = classifyFingerprint({ now, allowedSources: ["manual"], samples: [sample, {
      ...sample, zoneId: "corridor", zoneLabel: "Corridor", locationLabel: "Corridor",
    }], observations: sample.measurements });
    expect(result.reason).toBe("AMBIGUOUS_LOCATION");
    expect(result.zoneId).toBeNull();
  });
});
