import { z } from "zod";

import { currentSession } from "@/lib/auth/context";
import { promoteSession, requestFingerprint, revokeSession } from "@/lib/auth/session";
import { verifyCode } from "@/lib/auth/totp";
import { keyedHash, normaliseRecoveryCode, verifySecret } from "@/lib/crypto";
import { fail, json, route } from "@/lib/http";
import { serviceClient } from "@/lib/supabase/service";

export const dynamic = "force-dynamic";

const VerifyBody = z.object({
  code: z.string().min(6).max(20),
});

/** Ten tries, then the pending session dies and they start again from the password. */
const MAX_ATTEMPTS = 10;

export const POST = route(async (request: Request) => {
  const body = await readVerifyBody(request);
  const session = await currentSession();

  if (!session || session.principal_type !== "faculty" || session.base_role !== "admin") {
    return fail(403, "FORBIDDEN", "Not available for this account.");
  }
  if (!session.is_pending_2fa) {
    return fail(409, "ALREADY_AUTHENTICATED", "This session is already fully authenticated.");
  }

  const client = serviceClient();
  const { ipHash } = await requestFingerprint();

  // Attempts are counted against THIS pending session, not the account, so a burst of
  // wrong codes cannot be used to lock a colleague out of their own login.
  const attemptKey = keyedHash(`2fa:${session.session_id}`);

  const { count } = await client
    .from("login_attempts")
    .select("id", { count: "exact", head: true })
    .eq("identifier_hash", attemptKey)
    .eq("outcome", "TWO_FACTOR_FAILED");

  if ((count ?? 0) >= MAX_ATTEMPTS) {
    await revokeSession();
    return fail(429, "TOO_MANY_ATTEMPTS", "Too many attempts. Sign in again.");
  }

  const { data: credential } = await client
    .from("auth_credentials")
    .select("totp_secret_encrypted, recovery_codes_hashed")
    .eq("principal_type", "faculty")
    .eq("principal_id", session.principal_id)
    .maybeSingle();

  if (!credential?.totp_secret_encrypted) {
    return fail(409, "NOT_ENROLLED", "This account is not enrolled yet.");
  }

  const submitted = body.code.trim();
  let accepted = verifyCode(credential.totp_secret_encrypted, session.profile.email, submitted);
  let usedRecoveryCode = false;

  // Recovery codes are single-use: a matched code is removed from the array in the same
  // step that accepts it, so a shoulder-surfed code cannot be replayed.
  if (!accepted && credential.recovery_codes_hashed?.length) {
    const normalised = normaliseRecoveryCode(submitted);
    const stored = credential.recovery_codes_hashed;

    for (let index = 0; index < stored.length; index += 1) {
      const candidate = stored[index];
      if (candidate && (await verifySecret(normalised, candidate))) {
        accepted = true;
        usedRecoveryCode = true;
        await client
          .from("auth_credentials")
          .update({ recovery_codes_hashed: stored.filter((_, i) => i !== index) })
          .eq("principal_type", "faculty")
          .eq("principal_id", session.principal_id);
        break;
      }
    }
  }

  if (!accepted) {
    await client
      .from("login_attempts")
      .insert({ identifier_hash: attemptKey, ip_hash: ipHash, outcome: "TWO_FACTOR_FAILED" });
    return json({ status: "INVALID" as const, message: "That code is not valid." }, { status: 401 });
  }

  // Completing a verification is what finishes enrolment. Until this moment the admin
  // could still have been holding an authenticator that generates the wrong codes.
  await client
    .from("auth_credentials")
    .update({ totp_enrolled_at: new Date().toISOString(), last_login_at: new Date().toISOString() })
    .eq("principal_type", "faculty")
    .eq("principal_id", session.principal_id)
    .is("totp_enrolled_at", null);

  const promoted = await promoteSession();
  if (!promoted) {
    return fail(401, "SESSION_EXPIRED", "That took too long. Sign in again.");
  }

  await client.from("audit_logs").insert({
    actor_type: "faculty",
    actor_id: session.principal_id,
    action: usedRecoveryCode ? "TOTP_RECOVERY_CODE_USED" : "TOTP_VERIFIED",
    entity_type: "faculty",
    entity_id: session.principal_id,
  });

  await client
    .from("login_attempts")
    .insert({ identifier_hash: attemptKey, ip_hash: ipHash, outcome: "SUCCESS" });

  return json({ status: "OK" as const, landing_route: "/admin" });
});

async function readVerifyBody(request: Request) {
  const raw: unknown = await request.json().catch(() => ({}));
  return VerifyBody.parse(raw);
}
