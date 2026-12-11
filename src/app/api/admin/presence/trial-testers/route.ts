import { z } from "zod";

import { requireCapability } from "@/lib/auth/context";
import { CAPABILITIES } from "@/lib/auth/capabilities";
import { fail, json, readBody, route } from "@/lib/http";
import { serviceClient } from "@/lib/supabase/service";

export const dynamic = "force-dynamic";
const Body = z.object({ student_id: z.string().uuid() });

export const GET = route(async () => {
  await requireCapability(CAPABILITIES.MANAGE_NETWORKS);
  if (process.env.IVB_WIFI_FINGERPRINT_TRIAL_ENABLED !== "true") return json({ enabled: false, testers: [] });
  const { data, error } = await serviceClient().from("wifi_trial_authorizations")
    .select("student_id,authorized_at,consented_at,consent_version,revoked_at")
    .order("authorized_at", { ascending: false }).limit(500);
  if (error) return fail(503, "TRIAL_AUTHORIZATION_UNAVAILABLE", "Trial authorizations are not available. Apply the trial migration first.");
  return json({ testers: data ?? [] });
});

export const POST = route(async (request: Request) => {
  const staff = await requireCapability(CAPABILITIES.MANAGE_NETWORKS);
  if (process.env.IVB_WIFI_FINGERPRINT_TRIAL_ENABLED !== "true") return fail(404, "TRIAL_DISABLED", "The Wi-Fi fingerprinting trial is not enabled.");
  const { student_id: studentId } = await readBody(request, Body);
  const client = serviceClient();
  const { data: student, error: studentError } = await client.from("students").select("id,status").eq("id", studentId).maybeSingle();
  if (studentError) return fail(503, "STUDENT_LOOKUP_FAILED", "The student record could not be checked.");
  if (!student || student.status !== "active") return fail(404, "STUDENT_NOT_ACTIVE", "An active student account was not found.");
  const { error } = await client.from("wifi_trial_authorizations").upsert({
    student_id: studentId, authorized_by: staff.facultyId, authorized_at: new Date().toISOString(),
    consented_at: null, consent_version: null, revoked_at: null,
  }, { onConflict: "student_id" });
  if (error) return fail(503, "TRIAL_AUTHORIZATION_FAILED", "Trial authorization could not be saved.");
  return json({ authorized: true, consent_required: true }, { status: 201 });
});

export const DELETE = route(async (request: Request) => {
  await requireCapability(CAPABILITIES.MANAGE_NETWORKS);
  if (process.env.IVB_WIFI_FINGERPRINT_TRIAL_ENABLED !== "true") return fail(404, "TRIAL_DISABLED", "The Wi-Fi fingerprinting trial is not enabled.");
  const { student_id: studentId } = await readBody(request, Body);
  const now = new Date().toISOString();
  const client = serviceClient();
  const [authorization, sessions] = await Promise.all([
    client.from("wifi_trial_authorizations").update({ revoked_at: now, consented_at: null, consent_version: null }).eq("student_id", studentId).is("revoked_at", null).select("student_id").maybeSingle(),
    client.from("wifi_trial_sessions").update({ ended_at: now }).eq("student_id", studentId).is("ended_at", null),
  ]);
  if (authorization.error || sessions.error) return fail(503, "TRIAL_REVOCATION_FAILED", "Trial authorization could not be revoked.");
  if (!authorization.data) return fail(404, "TRIAL_TESTER_NOT_FOUND", "No active trial authorization was found.");
  return json({ authorized: false, sessions_ended: true });
});
