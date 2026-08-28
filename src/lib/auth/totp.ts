import "server-only";

import { Secret, TOTP } from "otpauth";

import { byteaToBuffer, bufferToBytea, decryptSecret, encryptSecret } from "@/lib/crypto";

/**
 * Two-factor authentication for administrators.
 *
 * Mandatory, and not negotiable in code: an admin account can export every student's
 * attendance and reset every PIN. It is the one account worth stealing, so a password
 * alone does not open it.
 *
 * The secret is encrypted at rest with a key that lives in the environment, not in the
 * database, so a dump of `auth_credentials` does not hand over anybody's authenticator.
 */

const ISSUER = "IVB Smart Attendance";

/** ±1 step of drift: one code either side of now. Enough for a phone that is a few seconds off. */
const VALIDATION_WINDOW = 1;

function buildTotp(secretBase32: string, label: string): TOTP {
  return new TOTP({
    issuer: ISSUER,
    label,
    algorithm: "SHA1", // What every authenticator app implements. Do not "upgrade" this.
    digits: 6,
    period: 30,
    secret: Secret.fromBase32(secretBase32),
  });
}

export interface TotpEnrolment {
  /** Shown once as a QR code and as text, then never again. */
  provisioningUri: string;
  secretBase32: string;
  /** Ready to store in auth_credentials.totp_secret_encrypted. */
  encrypted: string;
}

export function createEnrolment(email: string): TotpEnrolment {
  const secret = new Secret({ size: 20 });
  const totp = buildTotp(secret.base32, email);

  return {
    provisioningUri: totp.toString(),
    secretBase32: secret.base32,
    encrypted: bufferToBytea(encryptSecret(secret.base32)),
  };
}

/**
 * Rebuild the provisioning details for an enrolment that has ALREADY been started.
 *
 * THE BUG THIS EXISTS TO FIX. The enrol endpoint used to mint a new secret on every call,
 * and the enrolment screen calls it on every load. So: scan the QR, refresh the page or
 * come back to it, and the server silently replaced the secret behind the code your phone
 * was now generating. The authenticator showed a perfectly good code, the server compared
 * it against a different secret, and the admin got "That code is not valid" forever with
 * nothing anywhere explaining why.
 *
 * Resuming hands back the SAME secret, so the QR already scanned keeps working. It is not a
 * new disclosure: it goes to the same pending-2FA session, for the same account, that was
 * shown the secret a moment ago.
 */
export function resumeEnrolment(encryptedSecret: string, email: string): TotpEnrolment {
  const secretBase32 = decryptSecret(byteaToBuffer(encryptedSecret));

  return {
    provisioningUri: buildTotp(secretBase32, email).toString(),
    secretBase32,
    // Unchanged, and deliberately re-encrypted rather than passed through: the caller
    // writes this back, and a value that round-trips proves the column is still readable.
    encrypted: bufferToBytea(encryptSecret(secretBase32)),
  };
}

/**
 * Verify a six-digit code against the stored secret.
 *
 * `otpauth` compares in a fixed number of steps across the window, and a wrong code and a
 * malformed one both simply return false — the caller cannot distinguish "bad code" from
 * "no secret enrolled", which is the same discipline the login route follows.
 */
export function verifyCode(encryptedSecret: string, email: string, code: string): boolean {
  const cleaned = code.replace(/\s/g, "");
  if (!/^\d{6}$/.test(cleaned)) return false;

  let secretBase32: string;
  try {
    secretBase32 = decryptSecret(byteaToBuffer(encryptedSecret));
  } catch {
    return false;
  }

  const delta = buildTotp(secretBase32, email).validate({ token: cleaned, window: VALIDATION_WINDOW });
  return delta !== null;
}
