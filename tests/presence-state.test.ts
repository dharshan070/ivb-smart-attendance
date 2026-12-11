import { describe, expect, it } from "vitest";

import { hasActiveZonePresence, hasTrustedZonePresence } from "@/lib/presence/state";

const now = Date.parse("2026-12-06T10:00:00.000Z");
const aps = [
  { id: "room-a", zone_id: "room", enabled: true },
  { id: "room-b", zone_id: "room", enabled: true },
  { id: "hall", zone_id: "hall", enabled: true },
];
const event = (access_point_id: string, event_type: "ASSOCIATED" | "STILL_ASSOCIATED" | "DISASSOCIATED", secondsAgo: number) => ({
  access_point_id,
  event_type,
  observed_at: new Date(now - secondsAgo * 1000).toISOString(),
});

describe("multi-AP presence state", () => {
  it("keeps zone presence through roaming while another room AP is associated", () => {
    expect(hasActiveZonePresence({ zoneId: "room", now, accessPoints: aps, observations: [
      event("room-a", "DISASSOCIATED", 2), event("room-b", "ASSOCIATED", 1),
    ] })).toBe(true);
  });

  it("pauses when the final room AP disconnects", () => {
    expect(hasActiveZonePresence({ zoneId: "room", now, accessPoints: aps, observations: [
      event("room-a", "DISASSOCIATED", 2), event("room-b", "DISASSOCIATED", 1),
    ] })).toBe(false);
  });

  it("does not treat stale or disabled AP associations as presence", () => {
    expect(hasActiveZonePresence({ zoneId: "room", now, maxAgeSeconds: 60, accessPoints: aps, observations: [
      event("room-a", "ASSOCIATED", 61),
    ] })).toBe(false);
    expect(hasActiveZonePresence({ zoneId: "room", now, accessPoints: aps.map((ap) => ap.id === "room-a" ? { ...ap, enabled: false } : ap), observations: [
      event("room-a", "ASSOCIATED", 1),
    ] })).toBe(false);
  });

  it("ignores out-of-order older events for the same AP", () => {
    expect(hasActiveZonePresence({ zoneId: "room", now, accessPoints: aps, observations: [
      event("room-a", "DISASSOCIATED", 1), event("room-a", "ASSOCIATED", 2),
    ] })).toBe(false);
  });

  it("uses only observations whose server-observed source passed the campus network gate", () => {
    const trusted = { ...event("room-a", "ASSOCIATED", 1), source_on_campus: true };
    expect(hasTrustedZonePresence({ zoneId: "room", now, accessPoints: aps, observations: [trusted] })).toBe(true);
    expect(hasTrustedZonePresence({ zoneId: "room", now, accessPoints: aps, observations: [{ ...trusted, source_on_campus: false }] })).toBe(false);
  });
});
