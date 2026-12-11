import { timingSafeEqual } from "node:crypto";

import { fail, json, route } from "@/lib/http";
import { reconcileNetworkAttendance } from "@/lib/presence/attendance";
import { serviceClient } from "@/lib/supabase/service";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const PAGE_SIZE = 25;

function authorized(request: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < 32) return false;
  const received = Buffer.from(request.headers.get("authorization") ?? "", "utf8");
  const expected = Buffer.from(`Bearer ${secret}`, "utf8");
  return received.length === expected.length && timingSafeEqual(received, expected);
}

/** Re-check a rotating slice of verified identities so stale AP state recovers after outages/restarts. */
export const GET = route(async (request: Request) => {
  if (!authorized(request)) return fail(401, "NOT_AUTHORIZED", "A valid scheduler credential is required.");
  if (process.env.IVB_PRESENCE_INGEST_ENABLED !== "true" || process.env.IVB_NETWORK_ATTENDANCE_ENABLED !== "true") {
    return fail(503, "PRESENCE_DISABLED", "Network attendance reconciliation is disabled.");
  }

  const client = serviceClient();
  const { count, error: countError } = await client.from("student_network_identities")
    .select("student_id", { count: "exact", head: true })
    .not("verified_at", "is", null).is("revoked_at", null);
  if (countError) return fail(503, "PRESENCE_SCHEMA_UNAVAILABLE", "Identity mappings are unavailable.");
  const total = count ?? 0;
  if (total === 0) return json({ processed: 0, failed: 0, total: 0 });

  const pageCount = Math.ceil(total / PAGE_SIZE);
  // Rotate by UTC minute so repeated scheduled invocations cover every verified mapping.
  const page = Math.floor(Date.now() / 60_000) % pageCount;
  const start = page * PAGE_SIZE;
  const { data: identities, error } = await client.from("student_network_identities")
    .select("student_id,identity_hash")
    .not("verified_at", "is", null).is("revoked_at", null)
    .order("student_id").range(start, Math.min(start + PAGE_SIZE, total) - 1);
  if (error) return fail(503, "PRESENCE_SCHEMA_UNAVAILABLE", "Identity mappings are unavailable.");

  let processed = 0;
  let failed = 0;
  for (let index = 0; index < (identities ?? []).length; index += 5) {
    const batch = (identities ?? []).slice(index, index + 5);
    const results = await Promise.allSettled(batch.map((identity) =>
      reconcileNetworkAttendance(identity.student_id, identity.identity_hash),
    ));
    for (const result of results) {
      if (result.status === "fulfilled") processed += 1;
      else failed += 1;
    }
  }

  return json({ processed, failed, total, page, pages: pageCount });
});
