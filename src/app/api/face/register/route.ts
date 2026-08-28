import { requireStudent } from "@/lib/auth/context";
import { bufferToBytea } from "@/lib/crypto";
import { fail, json, readBody, route } from "@/lib/http";
import { serviceClient } from "@/lib/supabase/service";
import { rpc } from "@/lib/supabase/rpc";
import { ProbeInput, faceFailureMessage, toProbe } from "@/lib/verification/face/probe";
import { faceProvider, faceProviderName } from "@/lib/verification/face/provider";

export const dynamic = "force-dynamic";

/**
 * Register the student's face.
 *
 * Requires consent first. What is stored is whatever the provider calls a template — for
 * the AWS adapter that is a FaceId referencing a vector held in a Rekognition collection,
 * not an image and not a photograph.
 *
 * While no provider is connected this returns 501 and stores nothing. It does not pretend
 * to have registered a face, because every later check would then believe a template exists
 * that nothing can be matched against.
 */
export const POST = route(async (request: Request) => {
  const student = await requireStudent();
  const provider = await faceProvider();

  if (!provider) {
    return fail(
      501,
      "FACE_NOT_CONFIGURED",
      "Face registration is not available yet — no verification provider is connected.",
    );
  }

  const state = await rpc(serviceClient(), "ivb_face_consent_state", {
    p_student_id: student.studentId,
  });

  if (!state.granted) {
    return fail(403, "FACE_NO_CONSENT", "Give consent for facial verification before registering.");
  }

  const body = await readBody(request, ProbeInput);
  const result = await provider.enrol({ studentId: student.studentId, source: toProbe(body) });

  const client = serviceClient();

  if (!result.ok) {
    await rpc(client, "ivb_record_face_check", {
      p_student_id: student.studentId,
      p_lecture_id: null,
      p_occasion: "REGISTRATION",
      p_status: "FAIL",
      p_provider: provider.name,
      p_model_version: provider.modelVersion,
      p_match_score: null,
      p_liveness_score: null,
      p_reason: result.reason,
      // Keep the vendor's own words. NOT_CONFIGURED covers BOTH "we hold no credentials"
      // and "the vendor rejected the ones we hold", and this detail is the only thing that
      // tells them apart afterwards. Discarding it meant seven identical failure rows that
      // could not say which. Safe to store: detail is an error_message, never the request,
      // so the api_key and api_secret are not in it.
      p_metadata: result.detail ? { detail: result.detail } : null,
    });

    // 422 says "your image was unusable, do not bother retrying". For a missing credential
    // or an unreachable vendor that is a lie about whose fault it is — 503 is the honest
    // code, and it tells a caller the request was fine and the service was not.
    const ours = result.reason === "NOT_CONFIGURED" || result.reason === "PROVIDER_ERROR";
    return fail(ours ? 503 : 422, result.reason, faceFailureMessage(result.reason));
  }

  // Append-oriented: the previous template is deactivated rather than overwritten, so a
  // register taken last month stays explicable by the template that was live at the time.
  //
  // Note what is NOT done here: the old template is not deleted at the provider. It is
  // superseded, not withdrawn — deletion is what CONSENT WITHDRAWAL means, and conflating
  // the two would quietly discard a record the audit trail may need.
  await client
    .from("face_templates")
    .update({ is_active: false })
    .eq("student_id", student.studentId)
    .eq("is_active", true);

  await client.from("face_templates").insert({
    student_id: student.studentId,
    embedding: bufferToBytea(result.template),
    model_version: result.modelVersion,
    provider: provider.name,
    is_active: true,
  });

  await rpc(client, "ivb_record_face_check", {
    p_student_id: student.studentId,
    p_lecture_id: null,
    p_occasion: "REGISTRATION",
    p_status: "PASS",
    p_provider: provider.name,
    p_model_version: result.modelVersion,
    p_match_score: null,
    p_liveness_score: null,
    p_reason: null,
  });

  await client.from("audit_logs").insert({
    actor_type: "student",
    actor_id: student.studentId,
    action: "FACE_REGISTERED",
    entity_type: "student",
    entity_id: student.studentId,
    after: { provider: faceProviderName(), model_version: result.modelVersion },
  });

  return json({ status: "OK" as const, model_version: result.modelVersion });
});
