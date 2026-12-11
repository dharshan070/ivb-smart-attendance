import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";

import { verifyPresenceSignature } from "@/lib/presence/signature";

const secret = "example-only-test-secret-not-for-production-123456";
const now = 1_800_000_000_000;
const timestamp = String(Math.floor(now / 1000));
const rawBody = '{"healthy":true}';
const signatureHex = createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex");

describe("verifyPresenceSignature", () => {
  it("accepts a valid signature over the exact raw body", () => {
    expect(verifyPresenceSignature({ rawBody, timestamp, signatureHex, secret, nowMs: now })).toBeNull();
  });

  it("rejects a modified body or malformed signature", () => {
    expect(verifyPresenceSignature({ rawBody: `${rawBody} `, timestamp, signatureHex, secret, nowMs: now })).toBe("INVALID_SIGNATURE");
    expect(verifyPresenceSignature({ rawBody, timestamp, signatureHex: "xyz", secret, nowMs: now })).toBe("INVALID_SIGNATURE");
  });

  it("rejects expired and future timestamps outside the replay window", () => {
    expect(verifyPresenceSignature({ rawBody, timestamp: String(Number(timestamp) - 91), signatureHex, secret, nowMs: now })).toBe("STALE_SIGNATURE");
    expect(verifyPresenceSignature({ rawBody, timestamp: String(Number(timestamp) + 91), signatureHex, secret, nowMs: now })).toBe("STALE_SIGNATURE");
  });
});
