import { z } from "zod";

import { requireStudent } from "@/lib/auth/context";
import { loadLecture } from "@/lib/attendance/service";
import { byteaToBuffer } from "@/lib/crypto";
import { fail, json, readBody, route } from "@/lib/http";
import { serviceClient } from "@/lib/supabase/service";
import { rpc } from "@/lib/supabase/rpc";
import { ProbeInput, faceFailureMessage, toProbe } from "@/lib/verification/face/probe";
import { faceProvider } from "@/lib/verification/face/provider";

export const dynamic = "force-dynamic";

const CheckBody = z.intersection(
  z.object({
    lecture_id: z.string().uuid(),
    occasion: z.enum(["PUNCH_IN", "RESUME", "PUNCH_OUT"]),
  }),
  ProbeInput,
);

/**
 * Run a face check, and record the result.
 *
 * THIS IS WHERE THE DECISION HAPPENS — on the server, against a stored template, using the
 * configured provider. With the AWS adapter the browser sends only a liveness session id it
 * was given; the server fetches the verdict and the reference frame from AWS itself. The
 * browser never sends a score, a match boolean, or a liveness verdict, and there is no
 * field in this schema that would carry one.
 *
 * A PASS writes a row with a short expiry. The verification chain later asks only "is there
 * a live PASS for this student and lecture?" — a fact about a row this server wrote.
 *
 * `occasion` is accepted purely as a LABEL for the ledger. It widens nothing: the chain
 * derives the real occasion server-side, and a PASS is a PASS for that student and lecture
 * regardless of what this field claimed.
 */
export const POST = route(async (request: Request) => {
  const student = await requireStudent();
  const provider = await faceProvider();

  if (!provider) {
    return fail(501, "FACE_NOT_CONFIGURED", "Facial verification is not available yet.");
  }

  const body = await readBody(request, CheckBody);

  const lecture = await loadLecture(body.lecture_id);
  if (!lecture) return fail(404, "NO_SUCH_LECTURE", "That lecture does not exist.");

  const client = serviceClient();

  const { data: template } = await client
    .from("face_templates")
    .select("embedding, model_version")
    .eq("student_id", student.studentId)
    .eq("is_active", true)
    .order("registered_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (!template) {
    return fail(409, "FACE_NOT_REGISTERED", "Register your face before joining this lecture.");
  }

  const result = await provider.verify({
    studentId: student.studentId,
    template: byteaToBuffer(template.embedding),
    probe: toProbe(body),
    // A still photo of a photo must not pass. Where the provider can assess this, it is
    // demanded; where it cannot, `supportsLiveness` is false and that is visible rather
    // than quietly assumed away.
    requireLiveness: provider.supportsLiveness,
  });

  if (!result.ok) {
    // A THROTTLE IS NOT A REJECTION. Face++'s free tier shares 3 QPS with every other free
    // user, so a busy signal is routine — and telling a student their face did not match
    // when the truth is "we are queueing" is the difference between a retry and a student
    // convinced the system thinks they are an impostor.
    //
    // Recorded as ERROR, never FAIL, so it cannot pollute the calibration data either.
    const busy = result.reason === "PROVIDER_BUSY";
    // Our fault, not the student's: no usable credentials, or the vendor unreachable.
    // Grouped with BUSY for the status code because the request was fine and the service
    // was not — the difference is that retrying will not help until somebody fixes it.
    const ours = result.reason === "NOT_CONFIGURED" || result.reason === "PROVIDER_ERROR";

    await rpc(client, "ivb_record_face_check", {
      p_student_id: student.studentId,
      p_lecture_id: body.lecture_id,
      p_occasion: body.occasion,
      p_status: busy || ours ? "ERROR" : "FAIL",
      p_provider: provider.name,
      p_model_version: provider.modelVersion,
      p_match_score: null,
      p_liveness_score: null,
      p_reason: result.reason,
      // The vendor's own words, kept for diagnosis. NOT_CONFIGURED means both "we hold no
      // credentials" and "the vendor rejected ours", and only this separates them.
      p_metadata: result.detail ? { detail: result.detail } : null,
    });

    return json(
      { status: busy ? ("BUSY" as const) : ("FAILED" as const), reason: result.reason, message: faceFailureMessage(result.reason) },
      // 503 says the request was fine and the service was not; 422 says the image was
      // unusable and retrying is pointless. Getting this backwards for a missing credential
      // tells a student their face was the problem.
      { status: busy || ours ? 503 : 422 },
    );
  }

  // Every attempt is recorded, pass or fail. The scores go in for audit and for tuning the
  // threshold against real captures; no image goes anywhere.
  await rpc(client, "ivb_record_face_check", {
    p_student_id: student.studentId,
    p_lecture_id: body.lecture_id,
    p_occasion: body.occasion,
    p_status: result.match ? "PASS" : "FAIL",
    p_provider: provider.name,
    p_model_version: result.modelVersion,
    p_match_score: result.matchScore,
    p_liveness_score: result.livenessScore,
    p_reason: result.match ? null : "NO_MATCH",
    // The vendor's own recommended thresholds, kept so today's guessed threshold can become
    // tomorrow's calibrated one. See the ivb_face_calibration view.
    p_metadata: (result.detail ?? null) as never,
  });

  if (!result.match) {
    return json(
      { status: "FAILED" as const, reason: "NO_MATCH", message: faceFailureMessage("NO_MATCH") },
      { status: 422 },
    );
  }

  const readiness = await rpc(client, "ivb_face_readiness", {
    p_student_id: student.studentId,
    p_lecture_id: body.lecture_id,
  });

  // The score is deliberately NOT returned. Handing a caller "you scored 91.4" is handing
  // them a dial to tune against.
  return json({ status: "OK" as const, valid_for_seconds: readiness.ttl_seconds });
});
