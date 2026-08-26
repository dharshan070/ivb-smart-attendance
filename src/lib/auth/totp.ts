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
