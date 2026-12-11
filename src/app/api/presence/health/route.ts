import { z } from "zod";

import { fail, json, route } from "@/lib/http";
import { verifyPresenceSignature } from "@/lib/presence/signature";
import { serviceClient } from "@/lib/supabase/service";

export const dynamic = "force-dynamic";

const Body = z.object({
  controller_id: z.string().uuid(),
  event_id: z.string().trim().min(1).max(200),
  healthy: z.boolean(),
  detail_code: z.enum(["POLL_FAILED", "AUTH_FAILED", "AGENT_ERROR", "UPSTREAM_UNAVAILABLE"]).nullable().optional(),
});

/** Signed, replay-protected controller health signal. This endpoint never touches attendance. */
export const POST = route(async (request: Request) => {
  if (process.env.IVB_PRESENCE_INGEST_ENABLED !== "true") return fail(503, "PRESENCE_DISABLED", "Network presence ingestion is disabled.");
  const secret = process.env.IVB_PRESENCE_INGEST_SECRET?.trim();
  if (!secret || secret.length < 32) return fail(503, "PRESENCE_NOT_CONFIGURED", "Presence ingestion is not configured.");

  const raw = await request.text();
  if (raw.length > 4096) return fail(413, "PAYLOAD_TOO_LARGE", "Health payload is too large.");
  const signatureError = verifyPresenceSignature({
    rawBody: raw,
    timestamp: request.headers.get("x-ivb-timestamp") ?? "",
    signatureHex: request.headers.get("x-ivb-signature") ?? "",
    secret,
  });
  if (signatureError === "STALE_SIGNATURE") return fail(401, signatureError, "The signed request is outside the allowed time window.");
  if (signatureError) return fail(401, signatureError, "The health signature is invalid.");

  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return fail(400, "INVALID_JSON", "The payload must be valid JSON."); }
  const result = Body.safeParse(parsed);
  if (!result.success) return fail(400, "INVALID_HEALTH", "The health payload did not match the accepted format.");

  const client = serviceClient();
  const { data: controller, error: controllerError } = await client.from("presence_controllers")
    .select("id,enabled").eq("id", result.data.controller_id).maybeSingle();
  if (controllerError) return fail(503, "PRESENCE_SCHEMA_UNAVAILABLE", "Controller health storage is unavailable.");
  if (!controller?.enabled) return fail(403, "CONTROLLER_DISABLED", "This controller is not enabled.");

  const { error } = await client.from("presence_controller_health").insert({
    controller_id: controller.id,
    event_id: result.data.event_id,
    healthy: result.data.healthy,
    detail_code: result.data.healthy ? null : result.data.detail_code ?? "AGENT_ERROR",
  });
  if (error?.code === "23505") return json({ accepted: true, duplicate: true, attendance_changed: false }, { status: 202 });
  if (error) return fail(500, "HEALTH_STORE_FAILED", "The controller health signal could not be stored.");
  return json({ accepted: true, duplicate: false, attendance_changed: false }, { status: 202 });
});
