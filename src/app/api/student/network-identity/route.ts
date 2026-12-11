import { z } from "zod";

import { requireStudent } from "@/lib/auth/context";
import { keyedHash } from "@/lib/crypto";
import { fail, json, readBody, route } from "@/lib/http";
import { serviceClient } from "@/lib/supabase/service";

export const dynamic = "force-dynamic";

const Claim = z.discriminatedUnion("identity_kind", [
  z.object({ identity_kind: z.literal("network_username"), value: z.string().trim().min(3).max(200).refine((value) => !/[\u0000-\u001f\u007f]/.test(value)) }),
  z.object({ identity_kind: z.literal("device_mac"), value: z.string().trim().regex(/^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/i) }),
]);

export const GET = route(async () => {
  const student = await requireStudent();
  const { data, error } = await serviceClient().from("student_network_identities")
    .select("id,identity_kind,verified_at,created_at")
    .eq("student_id", student.studentId).is("revoked_at", null).maybeSingle();
  if (error) return fail(503, "IDENTITY_UNAVAILABLE", "Network identity status is unavailable.");
  return json({ identity: data ? { id: data.id, identity_kind: data.identity_kind, status: data.verified_at ? "verified" : "pending", created_at: data.created_at } : null });
});

export const POST = route(async (request: Request) => {
  const student = await requireStudent();
  const claim = await readBody(request, Claim);
  const normalizedValue = claim.identity_kind === "device_mac" ? claim.value.toLowerCase() : claim.value.trim().toLowerCase();
  // Persist only a keyed hash. The submitted network identifier is never written or returned.
  const identityHash = keyedHash(`${claim.identity_kind}:${normalizedValue}`);
  const { error } = await serviceClient().from("student_network_identities").insert({
    student_id: student.studentId,
    identity_kind: claim.identity_kind,
    identity_hash: identityHash,
  });
  if (error?.code === "23505") return fail(409, "IDENTITY_CLAIM_CONFLICT", "An active network identity claim already exists or this identity is already linked.");
  if (error) return fail(503, "IDENTITY_CLAIM_FAILED", "The network identity claim could not be submitted.");
  return json({ status: "pending_review" }, { status: 201 });
});

export const DELETE = route(async () => {
  const student = await requireStudent();
  const { data, error } = await serviceClient().from("student_network_identities")
    .update({ revoked_at: new Date().toISOString() })
    .eq("student_id", student.studentId).is("revoked_at", null).select("id").maybeSingle();
  if (error) return fail(503, "IDENTITY_REVOKE_FAILED", "The network identity claim could not be withdrawn.");
  if (!data) return fail(404, "IDENTITY_NOT_FOUND", "There is no active network identity claim to withdraw.");
  return json({ status: "withdrawn" });
});
