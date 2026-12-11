import { createHmac, timingSafeEqual } from "node:crypto";

export type PresenceSignatureError = "STALE_SIGNATURE" | "INVALID_SIGNATURE";

/** Verify timestamp + exact raw body signed with HMAC-SHA256; replay window is 90 seconds. */
export function verifyPresenceSignature(input: {
  rawBody: string;
  timestamp: string;
  signatureHex: string;
  secret: string;
  nowMs?: number;
}): PresenceSignatureError | null {
  const epoch = Number(input.timestamp);
  const nowMs = input.nowMs ?? Date.now();
  if (!Number.isInteger(epoch) || Math.abs(nowMs / 1000 - epoch) > 90) return "STALE_SIGNATURE";

  const expected = createHmac("sha256", input.secret).update(`${input.timestamp}.${input.rawBody}`).digest();
  if (!/^[0-9a-f]{64}$/i.test(input.signatureHex)) return "INVALID_SIGNATURE";
  const supplied = Buffer.from(input.signatureHex, "hex");
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return "INVALID_SIGNATURE";
  return null;
}
