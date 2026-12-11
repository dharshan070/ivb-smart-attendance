import { z } from "zod";

import { requireCapability } from "@/lib/auth/context";
import { CAPABILITIES } from "@/lib/auth/capabilities";
import { fail, json, readBody, route } from "@/lib/http";
import { classifyFingerprint, type WifiMeasurement, type WifiFingerprintSample } from "@/lib/presence/fingerprint";

export const dynamic = "force-dynamic";

const RequestBody = z.object({ scenario: z.enum(["classroom", "corridor", "ambiguous", "roaming", "stale"]) });

/** Non-persistent development exercise. It cannot write observations or attendance. */
export const POST = route(async (request: Request) => {
  await requireCapability(CAPABILITIES.MANAGE_NETWORKS);
  if (process.env.NODE_ENV === "production" || process.env.IVB_PRESENCE_SIMULATION_ENABLED !== "true") {
    return fail(404, "SIMULATION_DISABLED", "Presence simulation is available only in an explicitly enabled development environment.");
  }
  const { scenario } = await readBody(request, RequestBody);
  const now = Date.now();
  const classroom: WifiMeasurement[] = [
    { bssid: "02:00:00:00:00:01", signalDbm: -42 },
    { bssid: "02:00:00:00:00:02", signalDbm: -58 },
    { bssid: "02:00:00:00:00:03", signalDbm: -71 },
  ];
  const corridor: WifiMeasurement[] = [
    { bssid: "02:00:00:00:00:01", signalDbm: -68 },
    { bssid: "02:00:00:00:00:02", signalDbm: -45 },
    { bssid: "02:00:00:00:00:03", signalDbm: -61 },
  ];
  const samples: WifiFingerprintSample[] = [
    { zoneId: "demo-classroom", zoneLabel: "Demo classroom", locationLabel: "Room A", capturedAt: new Date(now).toISOString(), source: "controller", measurements: classroom },
    { zoneId: "demo-corridor", zoneLabel: "Demo corridor", locationLabel: "Hallway B", capturedAt: new Date(now).toISOString(), source: "controller", measurements: corridor },
  ];
  let observations = scenario === "corridor" ? corridor : classroom;
  if (scenario === "ambiguous") observations = classroom.map((x, i) => ({ ...x, signalDbm: Math.round((x.signalDbm + corridor[i]!.signalDbm) / 2) }));
  if (scenario === "roaming") observations = [{ ...classroom[0]! }, { ...corridor[1]! }, { ...classroom[2]! }];
  const observationCapturedAt = scenario === "stale" ? new Date(now - 10 * 60_000).toISOString() : new Date(now).toISOString();
  const result = classifyFingerprint({ observations, samples, now, observationCapturedAt });
  return json({ scenario, result, simulated: true, persisted: false, attendance_changed: false });
});
