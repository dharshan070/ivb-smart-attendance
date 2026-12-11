import { z } from "zod";

import { requireCapability } from "@/lib/auth/context";
import { CAPABILITIES } from "@/lib/auth/capabilities";
import { fail, json, readBody, route } from "@/lib/http";
import { serviceClient } from "@/lib/supabase/service";

export const dynamic = "force-dynamic";

const Action = z.object({ action: z.enum(["verify", "revoke"]), identity_id: z.string().uuid() });

export const GET = route(async () => {
  await requireCapability(CAPABILITIES.MANAGE_NETWORKS);
  const client = serviceClient();
  const { data: identities, error } = await client.from("student_network_identities")
    .select("id,student_id,identity_kind,verified_at,verified_by,created_at")
    .is("revoked_at", null).order("created_at", { ascending: false }).limit(200);
  if (error) return fail(503, "IDENTITY_REVIEW_UNAVAILABLE", "Network identity claims are unavailable.");
  const ids = [...new Set((identities ?? []).map((entry) => entry.student_id))];
  const { data: students, error: studentError } = ids.length
    ? await client.from("students").select("id,roll_number,full_name,status").in("id", ids)
    : { data: [], error: null };
  if (studentError) return fail(503, "IDENTITY_REVIEW_UNAVAILABLE", "Student details are unavailable.");
  const studentById = new Map((students ?? []).map((student) => [student.id, student]));
  return json({ identities: (identities ?? []).map((identity) => ({
    id: identity.id,
    identity_kind: identity.identity_kind,
    status: identity.verified_at ? "verified" : "pending",
    created_at: identity.created_at,
    verified_at: identity.verified_at,
    verified_by: identity.verified_by,
    student: studentById.get(identity.student_id) ?? null,
  })) });
});

export const POST = route(async (request: Request) => {
  const staff = await requireCapability(CAPABILITIES.MANAGE_NETWORKS);
  const action = await readBody(request, Action);
  const client = serviceClient();
  const query = client.from("student_network_identities").update(
    action.action === "verify"
      ? { verified_at: new Date().toISOString(), verified_by: staff.facultyId }
      : { revoked_at: new Date().toISOString() },
  ).eq("id", action.identity_id).is("revoked_at", null);
  const { data, error } = action.action === "verify"
    ? await query.is("verified_at", null).select("id").maybeSingle()
    : await query.select("id").maybeSingle();
  if (error) return fail(503, "IDENTITY_UPDATE_FAILED", "The network identity could not be updated.");
  if (!data) return fail(409, "IDENTITY_STATE_CHANGED", "The claim is no longer in a state that can be changed.");
  return json({ status: action.action === "verify" ? "verified" : "revoked" });
});
