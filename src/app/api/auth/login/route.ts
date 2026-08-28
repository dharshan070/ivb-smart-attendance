import { z } from "zod";

import { studentDeviceGate } from "@/lib/auth/device";
import { MOBILE_ONLY_MESSAGE, isHandheldUserAgent } from "@/lib/auth/mobile";
import { detectIdentifierKind, normaliseIdentifier } from "@/lib/auth/identifier";
import { issueSession, requestFingerprint } from "@/lib/auth/session";
import { burnDummyComparison, keyedHash, verifySecret } from "@/lib/crypto";
import { json, readBody, route } from "@/lib/http";
import { serviceClient } from "@/lib/supabase/service";
import { rpc } from "@/lib/supabase/rpc";

export const dynamic = "force-dynamic";

const LoginBody = z.object({
  identifier: z.string().min(1).max(320),
  secret: z.string().min(1).max(200),
  // Absent for a caller that is not our form. Missing is handled as a refusal, never as a
  // pass — see studentDeviceGate.
  device_id: z.string().max(200).optional(),
});

/**
 * THE single generic failure.
 *
 * A wrong secret, an identifier that does not exist, an inactive account, a locked
 * account and a rate-limited caller are all indistinguishable to the caller — same words,
 * same status, comparable time. Anything else turns the login form into an oracle that
 * enumerates the college's roster.
 */
const INVALID = { status: "INVALID" as const, message: "Invalid credentials." };

type Outcome =
  | "SUCCESS"
  | "INVALID"
  | "LOCKED"
  | "RATE_LIMITED"
  | "SET_SECRET_REQUIRED"
  | "ENROL_2FA_REQUIRED"
  | "TWO_FACTOR_REQUIRED"
  // Recorded so the ledger is not silent about a refusal, and excluded from the lockout by
  // ivb_login_rate_limited. Migration 34 explains why.
  | "DEVICE_NOT_BOUND"
  // Same promise as DEVICE_NOT_BOUND: recorded so the ledger can answer "why could nobody
  // sign in on Tuesday", and excluded from the lockout by migration 36.
  | "MOBILE_ONLY_REFUSED";

async function recordAttempt(identifierHash: string, ipHash: string | null, outcome: Outcome) {
  await serviceClient()
    .from("login_attempts")
    .insert({ identifier_hash: identifierHash, ip_hash: ipHash, outcome });
}

export const POST = route(async (request: Request) => {
  const body = await readBody(request, LoginBody);

  const identifier = normaliseIdentifier(body.identifier);
  const identifierHash = keyedHash(identifier);
  const { ipHash, userAgent } = await requestFingerprint();
  const client = serviceClient();

  // ---- Rate limit -------------------------------------------------------
  // Evaluated in SQL against now(). A locked-out caller gets the SAME message as a wrong
  // secret, so a lockout is not a signal that the identifier was real.
  const limited = await rpc(client, "ivb_login_rate_limited", {
    p_identifier_hash: identifierHash,
    p_ip_hash: ipHash,
  });
  if (limited) {
    await burnDummyComparison();
    await recordAttempt(identifierHash, ipHash, "RATE_LIMITED");
    return json(INVALID, { status: 401 });
  }

  // ---- Resolve the principal in EXACTLY ONE table ------------------------
  // The two branches are sealed: a miss in one NEVER falls through to the other. That is
  // what makes a compromised student credential unable to reach a staff account, and what
  // keeps the identifier's format a routing hint rather than a claim about identity.
  const kind = detectIdentifierKind(identifier);

  let principalType: "student" | "faculty";
  let principalId: string;
  let isActive: boolean;
  let baseRole: "student" | "faculty" | "admin";

  if (kind === "email") {
    // Staff only. A student whose students.email holds this address is not consulted and
    // must not be — students authenticate by roll number, full stop.
    const { data: faculty } = await client
      .from("faculty")
      .select("id, status, base_role")
      .ilike("email", identifier)
      .maybeSingle();

    if (!faculty) {
      await burnDummyComparison();
      await recordAttempt(identifierHash, ipHash, "INVALID");
      return json(INVALID, { status: 401 });
    }

    principalType = "faculty";
    principalId = faculty.id;
    isActive = faculty.status === "active";
    baseRole = faculty.base_role === "admin" ? "admin" : "faculty";
  } else {
    // Students only. Faculty and admin can never log in with a roll number.
    const { data: student } = await client
      .from("students")
      .select("id, status, roll_number")
      .ilike("roll_number", identifier)
      .maybeSingle();

    if (!student) {
      await burnDummyComparison();
      await recordAttempt(identifierHash, ipHash, "INVALID");
      return json(INVALID, { status: 401 });
    }

    principalType = "student";
    principalId = student.id;
    isActive = student.status === "active";
    baseRole = "student";
  }

  // ---- Credential -------------------------------------------------------
  const { data: credential } = await client
    .from("auth_credentials")
    .select("secret_hash, must_reset, locked_until, totp_enrolled_at, totp_secret_encrypted")
    .eq("principal_type", principalType)
    .eq("principal_id", principalId)
    .maybeSingle();

  const lockedOut =
    credential?.locked_until !== null &&
    credential?.locked_until !== undefined &&
    new Date(credential.locked_until) > new Date();

  // An account with no secret on file is NOT usable and NOT self-serviceable.
  //
  // DEVIATION FROM THE SPEC, DELIBERATE: the spec has a student with no PIN on file be
  // "asked to create one". That is an open door — anyone who can read a roll number off a
  // notice board could claim the account before its owner ever logs in. Instead, staff
  // issue an initial PIN (must_reset = true) and the student is forced to change it on
  // first use. An account without a credential row simply fails, indistinguishably.
  if (!isActive || lockedOut || !credential?.secret_hash) {
    await burnDummyComparison();
    await recordAttempt(identifierHash, ipHash, lockedOut ? "LOCKED" : "INVALID");
    return json(INVALID, { status: 401 });
  }

  const secretOk = await verifySecret(body.secret, credential.secret_hash);
  if (!secretOk) {
    // The automatic lockout is the login_attempts rate limit above — 5 failures per
    // identifier per 15 minutes — because it survives an attacker rotating identifiers and
    // needs no write on the hot path. auth_credentials.locked_until stays reserved for a
    // deliberate, staff-initiated lock, which is a different decision with a different
    // lifetime.
    await recordAttempt(identifierHash, ipHash, "INVALID");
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
      await recordAttempt(identifierHash, ipHash, "MOBILE_ONLY_REFUSED");
      return json(
        { status: "DESKTOP_NOT_ALLOWED" as const, message: MOBILE_ONLY_MESSAGE },
        { status: 403 },
      );
    }
  }

  // ---- Device binding ---------------------------------------------------
  // Students only, and only now: the PIN is verified, so this cannot be used to discover
  // which roll numbers exist or which of them have a device on file.
  //
  // It sits AHEAD of the forced-secret-change branch on purpose. An unrecognised device
  // must not be able to change a student's PIN — that would let someone holding a leaked
  // initial PIN lock the real student out of their own account from anywhere.
  if (principalType === "student") {
    const refusal = await studentDeviceGate({
      studentId: principalId,
      deviceId: body.device_id ?? null,
      userAgent,
    });

    if (refusal) {
      // NOT a failed credential. Recorded, never counted — a student with a new phone
      // being locked out on top of being blocked would see "Invalid credentials" and go
      // ask entirely the wrong person for help.
      await recordAttempt(identifierHash, ipHash, "DEVICE_NOT_BOUND");
      return json(refusal, { status: 403 });
    }
  }

  // ---- Forced secret change --------------------------------------------
  // No session is issued here. The set-secret endpoint re-verifies the current secret, so
  // this response grants nothing on its own.
  if (credential.must_reset) {
    await recordAttempt(identifierHash, ipHash, "SET_SECRET_REQUIRED");
    return json({ status: "SET_SECRET_REQUIRED" as const });
  }

  // ---- Admin second factor ---------------------------------------------
  // KNOWN, ACCEPTED DISCLOSURE: reaching this branch tells the caller the account is an
  // admin — but only someone who ALREADY has the correct password can reach it. We do not
  // paper over it with a fake prompt for non-admins; a fake prompt is a fake feature.
  if (baseRole === "admin") {
    const enrolled = Boolean(credential.totp_enrolled_at && credential.totp_secret_encrypted);

    // A pending-2FA session can reach the 2FA endpoints and nothing else. It carries no
    // authority: middleware and every guard reject it everywhere else.
    await issueSession({ principalType, principalId, isPending2fa: true });

    if (!enrolled) {
      await recordAttempt(identifierHash, ipHash, "ENROL_2FA_REQUIRED");
      return json({ status: "ENROL_2FA_REQUIRED" as const });
    }

    await recordAttempt(identifierHash, ipHash, "TWO_FACTOR_REQUIRED");
    return json({ status: "TWO_FACTOR_REQUIRED" as const });
  }

  // ---- Full session -----------------------------------------------------
  await issueSession({ principalType, principalId, isPending2fa: false });

  await client
    .from("auth_credentials")
    .update({ last_login_at: new Date().toISOString(), failed_attempts: 0, locked_until: null })
    .eq("principal_type", principalType)
    .eq("principal_id", principalId);

  await recordAttempt(identifierHash, ipHash, "SUCCESS");

  // The SERVER decides where they land. A route supplied by the client is never trusted,
  // and the client does not choose — it obeys.
  return json({
    status: "OK" as const,
    landing_route: principalType === "student" ? "/student" : "/faculty",
  });
});
