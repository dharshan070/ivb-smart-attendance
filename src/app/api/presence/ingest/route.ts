import { createHmac } from "node:crypto";
import { z } from "zod";

import { keyedHash } from "@/lib/crypto";
import { clientIp } from "@/lib/auth/session";
import { fail, json, route } from "@/lib/http";
import { reconcileNetworkAttendance } from "@/lib/presence/attendance";
import { verifyPresenceSignature } from "@/lib/presence/signature";
import { serviceClient } from "@/lib/supabase/service";
import { rpc } from "@/lib/supabase/rpc";

export const dynamic = "force-dynamic";

const Body = z.object({
  controller_id: z.string().uuid(),
  event_id: z.string().min(1).max(200),
  identity: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("network_username"), username: z.string().min(1).max(200) }),
    z.object({ kind: z.literal("device_mac"), mac: z.string().regex(/^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/i) }),
  ]),
  event: z.enum(["ASSOCIATED", "STILL_ASSOCIATED", "DISASSOCIATED"]),
  bssid: z.string().regex(/^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/i),
  ssid: z.string().min(1).max(128),
  observed_at: z.string().datetime({ offset: true }),
  rssi_dbm: z.number().int().min(-120).max(0).optional(),
});

/** Signed controller endpoint. Attendance reconciliation is separately feature-gated. */
export const POST = route(async (request: Request) => {
  if (process.env.IVB_PRESENCE_INGEST_ENABLED !== "true") {
    return fail(503, "PRESENCE_DISABLED", "Network presence ingestion is disabled.");
  }
  const secret = process.env.IVB_PRESENCE_INGEST_SECRET?.trim();
  if (!secret || secret.length < 32) return fail(503, "PRESENCE_NOT_CONFIGURED", "Presence ingestion is not configured.");

  const raw = await request.text();
  if (raw.length > 16_384) return fail(413, "PAYLOAD_TOO_LARGE", "Observation payload is too large.");
  const signatureError = verifyPresenceSignature({ rawBody: raw, timestamp: request.headers.get("x-ivb-timestamp") ?? "", signatureHex: request.headers.get("x-ivb-signature") ?? "", secret });
  if (signatureError === "STALE_SIGNATURE") return fail(401, signatureError, "The signed request is outside the allowed time window.");
  if (signatureError) return fail(401, signatureError, "The observation signature is invalid.");

  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return fail(400, "INVALID_JSON", "The payload must be valid JSON."); }
  const body = Body.safeParse(parsed);
  if (!body.success) return fail(400, "INVALID_OBSERVATION", "The observation did not match the accepted format.");
  const observation = body.data;
  const observationAgeSeconds = (Date.now() - Date.parse(observation.observed_at)) / 1000;
  if (observationAgeSeconds > 120) return fail(400, "STALE_OBSERVATION", "Observations older than two minutes are not accepted.");
  if (observationAgeSeconds < -30) return fail(400, "FUTURE_OBSERVATION", "Future observations are not accepted.");

  const client = serviceClient();
  const { data: controller } = await client.from("presence_controllers").select("id, enabled").eq("id", observation.controller_id).maybeSingle();
  if (!controller?.enabled) return fail(403, "CONTROLLER_DISABLED", "This controller is not enabled.");

  const withinRateLimit = await rpc(client, "ivb_presence_consume_ingest_limit", {
    p_controller_id: controller.id,
    p_window_minute: Math.floor(Date.now() / 60_000),
    p_max_requests: 5_000,
  });
  if (!withinRateLimit) return fail(429, "CONTROLLER_RATE_LIMITED", "This controller has reached its observation limit for the current minute.");

  const identityValue = observation.identity.kind === "network_username"
    ? observation.identity.username.trim().toLowerCase()
    : observation.identity.mac.toLowerCase();
  const identityHash = keyedHash(`${observation.identity.kind}:${identityValue}`);
  const { data: mapping } = await client.from("student_network_identities")
    .select("id,student_id").eq("identity_hash", identityHash).not("verified_at", "is", null).is("revoked_at", null).maybeSingle();
  if (!mapping) return fail(403, "IDENTITY_UNREGISTERED", "This network identity has not been verified and linked.");

  const bssid = observation.bssid.toLowerCase();
  const { data: ap } = await client.from("presence_access_points").select("id, zone_id, ssid")
    .eq("controller_id", controller.id).eq("bssid", bssid).eq("enabled", true).maybeSingle();
  if (!ap || ap.ssid !== observation.ssid) return fail(403, "ACCESS_POINT_UNREGISTERED", "This access point is not enabled for the controller.");

  const digest = createHmac("sha256", secret).update(raw).digest("hex");
  const sourceIp = await clientIp();
  let sourceOnCampus = false;
  if (sourceIp) {
    const network = await rpc(client, "ivb_ip_on_campus", { p_ip: sourceIp });
    sourceOnCampus = network.configured && network.on_campus;
  }
  const { error } = await client.from("presence_observations").insert({
    controller_id: controller.id,
    event_id: observation.event_id,
    identity_hash: identityHash,
    access_point_id: ap.id,
    event_type: observation.event,
    observed_at: observation.observed_at,
    rssi_dbm: observation.rssi_dbm ?? null,
    source_on_campus: sourceOnCampus,
    payload_digest: digest,
  });
  if (error && error.code !== "23505") return fail(500, "OBSERVATION_STORE_FAILED", "The observation could not be stored.");
  // Idempotent retries rerun reconciliation so a prior partial failure can recover.
  await reconcileNetworkAttendance(mapping.student_id, identityHash, { ip: sourceIp, onCampus: sourceOnCampus });
  return json({ accepted: true, duplicate: error?.code === "23505", attendance_reconciled: process.env.IVB_NETWORK_ATTENDANCE_ENABLED === "true", zone_configured: Boolean(ap.zone_id) }, { status: 202 });
});
