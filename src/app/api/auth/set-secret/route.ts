import { z } from "zod";

import { studentDeviceGate } from "@/lib/auth/device";
import { MOBILE_ONLY_MESSAGE, isHandheldUserAgent } from "@/lib/auth/mobile";
import { detectIdentifierKind, normaliseIdentifier } from "@/lib/auth/identifier";
import { minimumPasswordLength, validatePassword, validatePin } from "@/lib/auth/policy";
import { issueSession, requestFingerprint } from "@/lib/auth/session";
import { burnDummyComparison, hashSecret, keyedHash, verifySecret } from "@/lib/crypto";
import { json, readBody, route } from "@/lib/http";
import { serviceClient } from "@/lib/supabase/service";
import { rpc } from "@/lib/supabase/rpc";

export const dynamic = "force-dynamic";

const SetSecretBody = z.object({
  identifier: z.string().min(1).max(320),
  current_secret: z.string().min(1).max(200),
  new_secret: z.string().min(1).max(200),
  device_id: z.string().max(200).optional(),
});

const INVALID = { status: "INVALID" as const, message: "Invalid credentials." };

/**
 * First login, or a forced reset.
 *
 * The current secret is re-verified here. The SET_SECRET_REQUIRED response from /login
 * grants nothing on its own — it is a hint to the UI, not a token — so this endpoint
 * cannot be reached by skipping the password step.
 */
export const POST = route(async (request: Request) => {
  const body = await readBody(request, SetSecretBody);

  const identifier = normaliseIdentifier(body.identifier);
  const identifierHash = keyedHash(identifier);
  const { ipHash, userAgent } = await requestFingerprint();
  const client = serviceClient();

  const limited = await rpc(client, "ivb_login_rate_limited", {
    p_identifier_hash: identifierHash,
    p_ip_hash: ipHash,
  });
  if (limited) {
    await burnDummyComparison();
    return json(INVALID, { status: 401 });
  }

  // Same two sealed branches as /login. There is exactly one place in this codebase where
  // an identifier turns into a principal, and it never falls through.
  const kind = detectIdentifierKind(identifier);

  let principalType: "student" | "faculty";
  let principalId: string;
  let baseRole: "student" | "faculty" | "admin";
  let rollNumber = "";

  if (kind === "email") {
    const { data: faculty } = await client
      .from("faculty")
      .select("id, status, base_role")
      .ilike("email", identifier)
      .maybeSingle();

    if (!faculty || faculty.status !== "active") {
      await burnDummyComparison();
      return json(INVALID, { status: 401 });
    }
    principalType = "faculty";
    principalId = faculty.id;
    baseRole = faculty.base_role === "admin" ? "admin" : "faculty";
  } else {
    const { data: student } = await client
      .from("students")
      .select("id, status, roll_number")
      .ilike("roll_number", identifier)
      .maybeSingle();

    if (!student || student.status !== "active") {
      await burnDummyComparison();
      return json(INVALID, { status: 401 });
    }
    principalType = "student";
    principalId = student.id;
    baseRole = "student";
    rollNumber = student.roll_number;
  }

  const { data: credential } = await client
    .from("auth_credentials")
    .select("secret_hash, totp_enrolled_at, totp_secret_encrypted")
    .eq("principal_type", principalType)
    .eq("principal_id", principalId)
    .maybeSingle();

  if (!credential?.secret_hash || !(await verifySecret(body.current_secret, credential.secret_hash))) {
    await client
      .from("login_attempts")
      .insert({ identifier_hash: identifierHash, ip_hash: ipHash, outcome: "INVALID" });
    return json(INVALID, { status: 401 });
  }

  // ---- Phone only, when an administrator has asked for it ---------------
  // AHEAD of the device check on purpose. A desktop that will be refused regardless must
  // not first raise a rebind request, or the staff queue fills with rows whose only
  // possible answer is no.
  //
  // The User-Agent is a string the browser chooses to send, so this stops the casual case
  // and not a determined one — see src/lib/auth/mobile.ts. It runs at sign-in only and is
  // deliberately NOT part of the verification chain: a value the client picks has no
  // business deciding whether time accrues.
  if (principalType === "student") {
    const mobileOnly = await rpc(client, "ivb_get_setting", { p_key: "student_mobile_only" });

    if (mobileOnly === true && !isHandheldUserAgent(userAgent)) {
      await client
        .from("login_attempts")
        .insert({ identifier_hash: identifierHash, ip_hash: ipHash, outcome: "MOBILE_ONLY_REFUSED" });
      return json(
        { status: "DESKTOP_NOT_ALLOWED" as const, message: MOBILE_ONLY_MESSAGE },
        { status: 403 },
      );
    }
  }

  // ---- Device binding ---------------------------------------------------
  // This endpoint issues a FULL session and never required must_reset to be true, so a
  // student blocked at /login could otherwise walk around the gate by coming here and
  // "changing" their PIN. The same check, in the same place in the order, closes that.
  if (principalType === "student") {
    const refusal = await studentDeviceGate({
      studentId: principalId,
      deviceId: body.device_id ?? null,
      userAgent,
    });

    if (refusal) {
      await client
        .from("login_attempts")
        .insert({ identifier_hash: identifierHash, ip_hash: ipHash, outcome: "DEVICE_NOT_BOUND" });
      return json(refusal, { status: 403 });
    }
  }

  // ---- Policy -----------------------------------------------------------
  // Re-run server-side. The form checks the same rules for a fast reply; that check is a
  // courtesy and never the enforcement.
  const policy =
    principalType === "student"
      ? validatePin(body.new_secret, rollNumber)
      : validatePassword(body.new_secret, minimumPasswordLength(baseRole));

  if (!policy.ok) {
    // This message is about the NEW secret the caller just chose, so it leaks nothing
    // about whether the account exists — they already proved it does.
    return json({ status: "WEAK_SECRET" as const, message: policy.message }, { status: 400 });
  }

  if (await verifySecret(body.new_secret, credential.secret_hash)) {
    return json(
      { status: "WEAK_SECRET" as const, message: "Choose something different from your current one." },
      { status: 400 },
    );
  }

  await client
    .from("auth_credentials")
    .update({
      secret_hash: await hashSecret(body.new_secret),
      must_reset: false,
      failed_attempts: 0,
      locked_until: null,
    })
    .eq("principal_type", principalType)
    .eq("principal_id", principalId);

  await client.from("audit_logs").insert({
    actor_type: principalType,
    actor_id: principalId,
    action: "SECRET_CHANGED",
    entity_type: principalType,
    entity_id: principalId,
  });

  // ---- Now, and only now, a session ------------------------------------
  if (baseRole === "admin") {
    const enrolled = Boolean(credential.totp_enrolled_at && credential.totp_secret_encrypted);
    await issueSession({ principalType, principalId, isPending2fa: true });
    return json({ status: enrolled ? ("TWO_FACTOR_REQUIRED" as const) : ("ENROL_2FA_REQUIRED" as const) });
  }

  await issueSession({ principalType, principalId, isPending2fa: false });
  await client
    .from("auth_credentials")
    .update({ last_login_at: new Date().toISOString() })
    .eq("principal_type", principalType)
    .eq("principal_id", principalId);

  await client
    .from("login_attempts")
    .insert({ identifier_hash: identifierHash, ip_hash: ipHash, outcome: "SUCCESS" });

  return json({
    status: "OK" as const,
    landing_route: principalType === "student" ? "/student" : "/faculty",
  });
});
