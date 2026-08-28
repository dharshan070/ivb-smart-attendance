import QRCode from "qrcode";

import { currentSession } from "@/lib/auth/context";
import { createEnrolment, resumeEnrolment } from "@/lib/auth/totp";
import { hashSecret } from "@/lib/crypto";
import { newRecoveryCodes, normaliseRecoveryCode } from "@/lib/crypto";
import { fail, json, route } from "@/lib/http";
import { serviceClient } from "@/lib/supabase/service";

export const dynamic = "force-dynamic";

/**
 * Admin TOTP enrolment. Reachable only from a pending-2FA session.
 *
 * The secret is written now but `totp_enrolled_at` is NOT set until the admin proves they
 * can generate a code from it. An admin who scans a QR into an app that then fails is
 * otherwise locked out of their own account with no way back.
 *
 * Recovery codes are returned exactly once. Only their hashes are stored, so nobody —
 * including a database dump — can read them back.
 */
export const POST = route(async () => {
  const session = await currentSession();

  if (!session || session.principal_type !== "faculty" || session.base_role !== "admin") {
    return fail(403, "FORBIDDEN", "Not available for this account.");
  }
  if (!session.is_pending_2fa) {
    return fail(409, "ALREADY_AUTHENTICATED", "This session is already fully authenticated.");
  }

  const client = serviceClient();

  const { data: credential } = await client
    .from("auth_credentials")
    .select("totp_enrolled_at, totp_secret_encrypted")
    .eq("principal_type", "faculty")
    .eq("principal_id", session.principal_id)
    .maybeSingle();

  if (credential?.totp_enrolled_at) {
    // Re-enrolling would silently invalidate the authenticator they are already using.
    // A second admin resets 2FA for a colleague; there is no self-service bypass.
    return fail(409, "ALREADY_ENROLLED", "This account is already enrolled. Ask another administrator to reset it.");
  }

  // RESUME rather than restart when an enrolment is already part-way through.
  //
  // This endpoint is called every time the enrolment screen loads. Minting a new secret
  // each time meant a refresh — or simply coming back to the tab — silently replaced the
  // secret behind the QR the admin had already scanned. Their authenticator then produced
  // correct codes for a secret the server no longer held, and every one was rejected as
  // "That code is not valid" with nothing explaining why.
  //
  // totp_enrolled_at is still null here, so nothing the admin relies on yet is at stake.
  const pending = credential?.totp_secret_encrypted ?? null;
  const enrolment = pending
    ? resumeEnrolment(pending, session.profile.email)
    : createEnrolment(session.profile.email);

  // Recovery codes ARE reissued each time. They are shown exactly once, on this response,
  // so the set the admin can actually see has to be the set that is stored.
  const recoveryCodes = newRecoveryCodes();
  const hashedCodes = await Promise.all(
    recoveryCodes.map((code) => hashSecret(normaliseRecoveryCode(code))),
  );

  await client
    .from("auth_credentials")
    .update({
      totp_secret_encrypted: enrolment.encrypted,
      totp_enrolled_at: null,
      recovery_codes_hashed: hashedCodes,
    })
    .eq("principal_type", "faculty")
    .eq("principal_id", session.principal_id);

  await client.from("audit_logs").insert({
    actor_type: "faculty",
    actor_id: session.principal_id,
    action: pending ? "TOTP_ENROLMENT_RESUMED" : "TOTP_ENROLMENT_STARTED",
    entity_type: "faculty",
    entity_id: session.principal_id,
  });

  const qrDataUrl = await QRCode.toDataURL(enrolment.provisioningUri, {
    margin: 1,
    width: 240,
    color: { dark: "#d2e6ed", light: "#08222a" },
  });

  return json({
    status: "ENROLMENT_STARTED" as const,
    provisioning_uri: enrolment.provisioningUri,
    secret: enrolment.secretBase32,
    qr_data_url: qrDataUrl,
    recovery_codes: recoveryCodes,
  });
});
