import { z } from "zod";

import { requireStudent } from "@/lib/auth/context";
import { byteaToBuffer } from "@/lib/crypto";
import { fail, json, readBody, route } from "@/lib/http";
import { serviceClient } from "@/lib/supabase/service";
import { rpc } from "@/lib/supabase/rpc";
import {
  FACE_POLICY_VERSION,
  faceProvider,
  faceProviderName,
  isFaceEnabled,
} from "@/lib/verification/face/provider";

export const dynamic = "force-dynamic";

const ConsentBody = z.object({ granted: z.boolean() });

/**
 * The student's own consent to facial verification.
 *
 * Only the student can set this. There is deliberately no staff route to consent on
 * somebody's behalf — consent granted by an administrator is not consent, and biometric
 * data cannot be reissued the way a PIN can.
 *
 * WITHDRAWAL IS REAL. It deactivates the stored template in the same transaction, and where
 * a provider keeps its own copy, the adapter's deleteTemplate() removes that too.
 */
export const GET = route(async () => {
  const student = await requireStudent();

  const state = await rpc(serviceClient(), "ivb_face_consent_state", {
    p_student_id: student.studentId,
  });

  return json({
    ...state,
    current_policy_version: FACE_POLICY_VERSION,
    provider: faceProviderName(),
    face_enabled: isFaceEnabled(),
  });
});

export const POST = route(async (request: Request) => {
  const student = await requireStudent();
  const body = await readBody(request, ConsentBody);
  const client = serviceClient();

  // Read the templates BEFORE recording the withdrawal, because recording it deactivates
  // them and we still need their provider references in order to delete the biometric.
  const { data: templates } = body.granted
    ? { data: [] }
    : await client
        .from("face_templates")
        .select("embedding")
        .eq("student_id", student.studentId)
        .eq("is_active", true);

  const result = await rpc(client, "ivb_record_face_consent", {
    p_student_id: student.studentId,
    p_granted: body.granted,
    p_policy_version: FACE_POLICY_VERSION,
  });

  if (!result.ok) {
    return fail(400, result.error ?? "REFUSED", "That change could not be recorded.");
  }

  // ---- Delete the biometric at the provider ------------------------------
  //
  // Deactivating our row stops US using it. For a provider that holds the vector on its own
  // side — which AWS Rekognition does — only this removes it. Skipping it would leave a
  // withdrawal that is true in our database and false in the world.
  //
  // Order matters: the local record is written FIRST, so a provider outage can never leave
  // a student unable to withdraw. If the remote delete then fails, we say so plainly rather
  // than reporting a clean success, and the audit entry names it for follow-up.
  let remoteDeleted = 0;
  let remoteFailed = 0;

  if (!body.granted && templates && templates.length > 0) {
    const provider = await faceProvider();

    if (provider) {
      for (const template of templates) {
        try {
          await provider.deleteTemplate(byteaToBuffer(template.embedding));
          remoteDeleted += 1;
        } catch (error) {
          remoteFailed += 1;
          console.error("[ivb] face template deletion failed at provider", error);
        }
      }
    }

    await client.from("audit_logs").insert({
      actor_type: "student",
      actor_id: student.studentId,
      action: remoteFailed > 0 ? "FACE_TEMPLATE_DELETION_INCOMPLETE" : "FACE_TEMPLATE_DELETED",
      entity_type: "student",
      entity_id: student.studentId,
      after: {
        provider: faceProviderName(),
        deactivated: result.templates_deactivated ?? 0,
        deleted_at_provider: remoteDeleted,
        failed_at_provider: remoteFailed,
      },
    });
  }

  return json({
    status: "OK" as const,
    granted: result.granted,
    templates_deactivated: result.templates_deactivated ?? 0,
    deleted_at_provider: remoteDeleted,
    // Surfaced so the UI can tell the student the truth rather than an optimistic version.
    deletion_incomplete: remoteFailed > 0,
  });
});
