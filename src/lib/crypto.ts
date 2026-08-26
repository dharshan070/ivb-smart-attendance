import "server-only";

import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  createHash,
  randomBytes,
  randomInt,
  scrypt as scryptCallback,
  timingSafeEqual,
} from "node:crypto";
import { promisify } from "node:util";

import { env } from "@/lib/env";

const scrypt = promisify(scryptCallback) as (
  password: string | Buffer,
  salt: string | Buffer,
  keylen: number,
  options: { N: number; r: number; p: number; maxmem: number },
) => Promise<Buffer>;

/* ===========================================================================
   Keyed hashing — for values we must be able to MATCH but must never be able to READ.
   =========================================================================== */

/**
 * HMAC-SHA256 under the server pepper.
 *
 * Used for login_attempts.identifier_hash, app_sessions.ip_hash and an interval's
 * client_ip_hash / device_fingerprint_hash. A plain SHA-256 of a roll number would be
 * trivially reversible — the roll number space is small and structured — so the pepper is
 * what makes a database dump useless as a roster or a movement log.
 */
export function keyedHash(value: string): string {
  return createHmac("sha256", env.hashPepper).update(value.trim().toLowerCase()).digest("hex");
}

/** Plain SHA-256. Only for session tokens, which are already 256 bits of randomness. */
export function tokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/* ===========================================================================
   Secrets — PINs and passwords
   =========================================================================== */

// 16 MiB of memory per hash. High enough to make offline cracking expensive, low enough
// that a lecture hall logging in at once does not exhaust a serverless function.
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;
const SCRYPT_MAXMEM = 64 * 1024 * 1024;

/**
 * Hash a PIN or password. Format: `scrypt$N$r$p$salt$hash`, all base64url.
 *
 * HONEST NOTE ON PINs: a 4–6 digit PIN carries at most ~20 bits of entropy. No hash
 * function fixes that. What actually protects a student account is the rate limit, the
 * lockout, and — from Phase 6 and Phase 7 — the network and face checks. Do not read this
 * function as making a PIN strong; it makes a STOLEN DATABASE not immediately useful.
 */
export async function hashSecret(secret: string): Promise<string> {
  const salt = randomBytes(16);
  const derived = await scrypt(secret.normalize("NFKC"), salt, SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: SCRYPT_MAXMEM,
  });
  return [
    "scrypt",
    SCRYPT_N,
    SCRYPT_R,
    SCRYPT_P,
    salt.toString("base64url"),
    derived.toString("base64url"),
  ].join("$");
}

/** Constant-time verification against a stored `scrypt$…` string. */
export async function verifySecret(secret: string, stored: string | null): Promise<boolean> {
  if (!stored) return false;

  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;

  const n = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  const salt = Buffer.from(parts[4] ?? "", "base64url");
  const expected = Buffer.from(parts[5] ?? "", "base64url");
  if (!Number.isFinite(n) || !Number.isFinite(r) || !Number.isFinite(p) || expected.length === 0) {
    return false;
  }

  const derived = await scrypt(secret.normalize("NFKC"), salt, expected.length, {
    N: n,
    r,
    p,
    maxmem: SCRYPT_MAXMEM,
  });

  return derived.length === expected.length && timingSafeEqual(derived, expected);
}

/**
 * A hash of a fixed throwaway value, at the same cost as a real one.
 *
 * The login resolver runs this when an identifier does not exist, so that "no such roll
 * number" and "wrong PIN" take comparable time. Without it, a stopwatch enumerates your
 * entire student roster.
 */
const DUMMY_HASH_PROMISE: Promise<string> = hashSecret("ivb-dummy-secret-for-constant-time-comparison");

export async function burnDummyComparison(): Promise<void> {
  await verifySecret("not-the-secret", await DUMMY_HASH_PROMISE);
}

/* ===========================================================================
   Session tokens and recovery codes
   =========================================================================== */

/** 256 bits of entropy. Opaque: it decodes to nothing, so it can carry no role claim. */
export function newSessionToken(): string {
  return randomBytes(32).toString("base64url");
}

/** Ten single-use recovery codes, shown once at admin 2FA enrolment and never again. */
export function newRecoveryCodes(count = 10): string[] {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no I/O/0/1 — these get read aloud
  const codes: string[] = [];
  for (let i = 0; i < count; i += 1) {
    let code = "";
    for (let c = 0; c < 10; c += 1) {
      if (c === 5) code += "-";
      code += alphabet[randomInt(alphabet.length)];
    }
    codes.push(code);
  }
  return codes;
}

export function normaliseRecoveryCode(code: string): string {
  return code.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

/**
 * A randomly issued PIN, for a staff member to hand to a student.
 *
 * Generated here rather than chosen by the staff member: a person picking PINs for a class
 * of sixty picks patterns, and a pattern that staff can guess is a pattern anyone can. The
 * student is forced to replace it on first use regardless.
 *
 * The caller must still run it past validatePin() with the student's roll number — this
 * function cannot know the roll number, and a PIN sitting inside it is the first thing
 * anybody would try.
 */
export function newNumericPin(length = 6): string {
  let pin = "";
  for (let i = 0; i < length; i += 1) pin += String(randomInt(10));
  return pin;
}

/**
 * A temporary staff password, issued on reset. Readable aloud over a phone: no characters
 * that argue about whether they are a one, an ell, an oh or a zero.
 */
export function newTemporaryPassword(): string {
  const alphabet = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const groups: string[] = [];
  for (let g = 0; g < 4; g += 1) {
    let chunk = "";
    for (let c = 0; c < 4; c += 1) chunk += alphabet[randomInt(alphabet.length)];
    groups.push(chunk);
  }
  return groups.join("-");
}

/* ===========================================================================
   TOTP secret encryption at rest
   =========================================================================== */

function encryptionKey(): Buffer {
  const key = Buffer.from(env.totpEncryptionKey, "base64");
  if (key.length !== 32) {
    throw new Error("IVB_TOTP_ENC_KEY must be exactly 32 bytes, base64-encoded.");
  }
  return key;
}

/** AES-256-GCM. Layout: iv(12) ‖ tag(16) ‖ ciphertext. */
export function encryptSecret(plaintext: string): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
}

export function decryptSecret(payload: Buffer): string {
  const iv = payload.subarray(0, 12);
  const tag = payload.subarray(12, 28);
  const ciphertext = payload.subarray(28);
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}

/**
 * Postgres hands a `bytea` back to PostgREST as a `\x…` hex string. Round-trip helpers so
 * the encryption layer never has to think about the wire format.
 */
export function byteaToBuffer(value: string): Buffer {
  return Buffer.from(value.startsWith("\\x") ? value.slice(2) : value, "hex");
}

export function bufferToBytea(value: Buffer): string {
  return `\\x${value.toString("hex")}`;
}
