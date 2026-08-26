import { requireStudent } from "@/lib/auth/context";
import { fail, json, route } from "@/lib/http";
import { serviceClient } from "@/lib/supabase/service";
import { rpc } from "@/lib/supabase/rpc";
import { faceProvider } from "@/lib/verification/face/provider";

export const dynamic = "force-dynamic";

/**
 * Start a liveness challenge.
 *
 * THIS server creates the session and hands the browser only its id. The browser performs
 * the challenge directly against the vendor; it never sends us pixels and never sends us a
 * verdict. When the challenge finishes, `/api/face/check` fetches the result and the
 * reference frame from the vendor using this same id.
 *
 * The id is therefore not a secret worth much on its own: without our server calling
 * GetFaceLivenessSessionResults, a completed session proves nothing to anybody.
 */
export const POST = route(async () => {
  const student = await requireStudent();
  const provider = await faceProvider();

  if (!provider) {
    return fail(501, "FACE_NOT_CONFIGURED", "Facial verification is not available yet.");
  }
  if (!provider.beginLiveness) {
    return fail(
      501,
      "LIVENESS_NOT_SUPPORTED",
      "The connected verification provider has no liveness challenge.",
    );
  }

  // Consent gates even starting a challenge — a liveness session captures a video selfie,
  // and capturing one from a student who has not agreed is the thing consent exists to
  // prevent.
  const consent = await rpc(serviceClient(), "ivb_face_consent_state", {
    p_student_id: student.studentId,
  });

  if (!consent.granted) {
    return fail(403, "FACE_NO_CONSENT", "Give consent for facial verification first.");
  }

  const session = await provider.beginLiveness();

  if ("error" in session) {
    return fail(502, session.error, "Could not start the check. Try again in a moment.");
  }

  return json({ status: "OK" as const, session_id: session.sessionId, provider: provider.name });
});
