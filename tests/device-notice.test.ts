import { describe, expect, it, vi } from "vitest";

import {
  DEVICE_NOTICE_COOKIE,
  DEVICE_NOTICE_TTL_MINUTES,
  encodeDeviceNotice,
  parseDeviceNotice,
} from "@/lib/auth/device-notice";

/**
 * The device notice is the one piece of the sign-in path that reads client-supplied data
 * back in. Everything else in this suite talks to the database because the rules live
 * there; this parser is genuinely pure, and a value that survives it goes on to be used as
 * a primary key lookup — so it is worth pinning down directly.
 */

const REAL_UUID = "3f1a9c72-5e84-4d61-9b02-7ac6e15d8f43";

describe("the device notice cookie", () => {
  it("round-trips both states", () => {
    expect(parseDeviceNotice(encodeDeviceNotice({ state: "UNIDENTIFIED" }))).toEqual({
      state: "UNIDENTIFIED",
    });

    expect(
      parseDeviceNotice(encodeDeviceNotice({ state: "NOT_BOUND", requestId: REAL_UUID })),
    ).toEqual({ state: "NOT_BOUND", requestId: REAL_UUID });
  });

  it("never carries anything but the state and a request id", () => {
    // If this ever grows a fingerprint, a roll number or a policy name, it stops being a
    // note and becomes a token worth stealing.
    expect(encodeDeviceNotice({ state: "UNIDENTIFIED" })).toBe("unidentified");
    expect(encodeDeviceNotice({ state: "NOT_BOUND", requestId: REAL_UUID })).toBe(
      `request:${REAL_UUID}`,
    );
  });

  it("refuses anything that is not exactly a uuid", () => {
    const rejected = [
      // The shapes an attacker actually tries, since this value reaches a .eq() lookup.
      "request:' or 1=1 --",
      "request:00000000-0000-0000-0000-00000000000",       // one character short
      "request:00000000-0000-0000-0000-0000000000000",      // one too long
      "request:zzzzzzzz-zzzz-zzzz-zzzz-zzzzzzzzzzzz",       // right shape, not hex
      `request:${REAL_UUID} `,                              // trailing space
      `request:${REAL_UUID};request:${REAL_UUID}`,          // two, hoping one is taken
      "request:",
      "request",
      REAL_UUID,                                            // no prefix
      "UNIDENTIFIED",                                       // wrong case
      "unidentified ",
      "",
    ];

    for (const value of rejected) {
      expect(parseDeviceNotice(value), value).toBeNull();
    }
  });

  it("treats a missing cookie as nothing pending, not as an error", () => {
    expect(parseDeviceNotice(null)).toBeNull();
    expect(parseDeviceNotice(undefined)).toBeNull();
  });

  it("keeps a name and a lifetime that the rest of the system agrees on", () => {
    expect(DEVICE_NOTICE_COOKIE).toBe("ivb_device_notice");
    // Long enough to walk to the office; short enough that a shared computer does not
    // hand the next person someone else's pending request.
    expect(DEVICE_NOTICE_TTL_MINUTES).toBeGreaterThanOrEqual(15);
    expect(DEVICE_NOTICE_TTL_MINUTES).toBeLessThanOrEqual(60);
  });
});

describe("the device fingerprint", () => {
  it("is a keyed hash, and is null for anything empty", async () => {
    // device.ts is server-only and reaches for next/headers to set the notice cookie.
    // Neither exists in a bare node test, and neither is what is under test here.
    vi.doMock("server-only", () => ({}));
    vi.doMock("next/headers", () => ({ cookies: async () => ({ set: () => {} }) }));

    const { deviceFingerprint } = await import("@/lib/auth/device");

    // Nothing usable must ever produce a value. Binding an empty string would afterwards
    // "match" every other client that also sent nothing.
    expect(deviceFingerprint(null)).toBeNull();
    expect(deviceFingerprint(undefined)).toBeNull();
    expect(deviceFingerprint("")).toBeNull();
    expect(deviceFingerprint("   ")).toBeNull();

    const hashed = deviceFingerprint(REAL_UUID);
    expect(hashed).toMatch(/^[0-9a-f]{64}$/);

    // The raw id must not be recoverable by reading the stored value.
    expect(hashed).not.toContain(REAL_UUID);

    // Stable, or a student would need re-approving on every single sign-in.
    expect(deviceFingerprint(REAL_UUID)).toBe(hashed);

    // And distinct per device, or one binding would admit everybody.
    expect(deviceFingerprint("a-different-device")).not.toBe(hashed);
  });
});
