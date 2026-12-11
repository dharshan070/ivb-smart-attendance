export interface PresenceEventState {
  access_point_id: string | null;
  event_type: "ASSOCIATED" | "STILL_ASSOCIATED" | "DISASSOCIATED";
  observed_at: string;
  source_on_campus?: boolean;
}

export interface PresenceAccessPointState {
  id: string;
  zone_id: string | null;
  enabled: boolean;
}

/** True only while at least one fresh, enabled AP in the target zone is associated. */
export function hasActiveZonePresence(input: {
  zoneId: string;
  observations: PresenceEventState[];
  accessPoints: PresenceAccessPointState[];
  now?: number;
  maxAgeSeconds?: number;
}): boolean {
  const now = input.now ?? Date.now();
  const maxAge = input.maxAgeSeconds ?? 120;
  const latestByAp = new Map<string, PresenceEventState>();
  for (const event of input.observations) {
    if (!event.access_point_id) continue;
    const previous = latestByAp.get(event.access_point_id);
    const observedAt = Date.parse(event.observed_at);
    const previousAt = previous ? Date.parse(previous.observed_at) : Number.NEGATIVE_INFINITY;
    if (!Number.isFinite(observedAt) || observedAt > now + 30_000) continue;
    if (!previous || observedAt > previousAt || (observedAt === previousAt && event.event_type === "DISASSOCIATED")) {
      latestByAp.set(event.access_point_id, event);
    }
  }
  const apById = new Map(input.accessPoints.map((accessPoint) => [accessPoint.id, accessPoint]));
  for (const [id, event] of latestByAp) {
    const accessPoint = apById.get(id);
    const age = (now - Date.parse(event.observed_at)) / 1000;
    if (accessPoint?.enabled && accessPoint.zone_id === input.zoneId && event.event_type !== "DISASSOCIATED" && age >= 0 && age <= maxAge) return true;
  }
  return false;
}

/** Same zone-state rule, but only observations whose server-observed source passed campus CIDR. */
export function hasTrustedZonePresence(input: {
  zoneId: string;
  observations: PresenceEventState[];
  accessPoints: PresenceAccessPointState[];
  now?: number;
  maxAgeSeconds?: number;
}): boolean {
  return hasActiveZonePresence({
    ...input,
    observations: input.observations.filter((event) => event.source_on_campus === true),
  });
}
