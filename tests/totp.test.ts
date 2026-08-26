import { Secret, TOTP } from "otpauth";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * The admin second factor, proved rather than assumed.
 *
 * Written after a report of "the correct OTP is rejected as INVALID". These pin down every
 * part of the maths that could plausibly produce that symptom — the digit count, the
 * period, the hash, the drift window, leading zeros, and the encryption round trip — so
 * that the next time someone cannot sign in, this suite says whether the algorithm is the
 * thing to look at.
 *
 * No secret and no code is hard-coded here. Every one is generated inside the test and
 * lives only for the length of it.
 */

// totp.ts is server-only. Nothing it does in this suite touches a request.
vi.doMock("server-only", () => ({}));

type TotpModule = typeof import("@/lib/auth/totp");
let createEnrolment: TotpModule["createEnrolment"];
let verifyCode: TotpModule["verifyCode"];

/** The provisioning parameters an authenticator app is told to use. */
const PERIOD = 30;
const DIGITS = 6;
const ALGORITHM = "SHA1";

beforeAll(async () => {
  ({ createEnrolment, verifyCode } = await import("@/lib/auth/totp"));
});

afterEach(() => {
  vi.useRealTimers();
});

/** Stand in for the phone: the same maths an authenticator app runs. */
function authenticatorApp(secretBase32: string) {
  return new TOTP({
    algorithm: ALGORITHM,
    digits: DIGITS,
    period: PERIOD,
    secret: Secret.fromBase32(secretBase32),
  });
}

describe("the admin authenticator", () => {
  it("accepts the code the authenticator is showing right now", () => {
    const enrolment = createEnrolment("admin@ivb.edu");
    const code = authenticatorApp(enrolment.secretBase32).generate();

    expect(verifyCode(enrolment.encrypted, "admin@ivb.edu", code)).toBe(true);
  });

  it("rejects a code that is simply wrong", () => {
    const enrolment = createEnrolment("admin@ivb.edu");
    const real = authenticatorApp(enrolment.secretBase32).generate();

    // Walk one digit so the wrong code is still six digits and still numeric — the
    // interesting failure is a plausible code, not a malformed one.
    const wrong = String((Number(real) + 1) % 1_000_000).padStart(DIGITS, "0");

    expect(verifyCode(enrolment.encrypted, "admin@ivb.edu", wrong)).toBe(false);
  });

  it("rejects a code that has expired", () => {
    const enrolment = createEnrolment("admin@ivb.edu");
    const app = authenticatorApp(enrolment.secretBase32);

    // Five minutes stale — ten periods back, far outside the drift window.
    const stale = app.generate({ timestamp: Date.now() - 5 * 60 * 1000 });
    expect(verifyCode(enrolment.encrypted, "admin@ivb.edu", stale)).toBe(false);

    // And a code from the future is no better.
    const early = app.generate({ timestamp: Date.now() + 5 * 60 * 1000 });
    expect(verifyCode(enrolment.encrypted, "admin@ivb.edu", early)).toBe(false);
  });

  it("allows exactly one step of drift either side, and no more", () => {
    const enrolment = createEnrolment("admin@ivb.edu");
    const app = authenticatorApp(enrolment.secretBase32);
    const now = Date.now();

    // A phone a few seconds slow or fast still works — that is the whole point of a window.
    expect(
      verifyCode(enrolment.encrypted, "admin@ivb.edu", app.generate({ timestamp: now - PERIOD * 1000 })),
    ).toBe(true);
    expect(
      verifyCode(enrolment.encrypted, "admin@ivb.edu", app.generate({ timestamp: now + PERIOD * 1000 })),
    ).toBe(true);

    // Two steps out is a phone with a genuinely wrong clock, and is refused.
    expect(
      verifyCode(enrolment.encrypted, "admin@ivb.edu", app.generate({ timestamp: now - 2 * PERIOD * 1000 })),
    ).toBe(false);
  });

  it("accepts a code with a leading zero", () => {
    // THE CLASSIC BUG: a six-digit code that has been through a number somewhere arrives as
    // five digits and never matches. "012345" must stay "012345" from the input box to the
    // comparison. Deterministic, not left to a one-in-ten chance.
    const enrolment = createEnrolment("admin@ivb.edu");
    const app = authenticatorApp(enrolment.secretBase32);

    const start = Date.now();
    let found: { at: number; code: string } | null = null;

    for (let step = 0; step < 5000 && !found; step += 1) {
      const at = start + step * PERIOD * 1000;
      const code = app.generate({ timestamp: at });
      if (code.startsWith("0")) found = { at, code };
    }

    expect(found, "no leading-zero code found in 5000 periods").not.toBeNull();
    expect(found!.code).toHaveLength(DIGITS);
    expect(found!.code[0]).toBe("0");

    // Stand the server's clock in that period and the code must verify.
    vi.useFakeTimers();
    vi.setSystemTime(found!.at);
    expect(verifyCode(enrolment.encrypted, "admin@ivb.edu", found!.code)).toBe(true);

    // And the same digits as a number would be five characters — which must NOT verify,
    // proving the check is not quietly coercing.
    expect(verifyCode(enrolment.encrypted, "admin@ivb.edu", String(Number(found!.code)))).toBe(false);
  });

  it("will not let one admin's authenticator open another admin's account", () => {
    const mine = createEnrolment("admin@ivb.edu");
    const theirs = createEnrolment("someone.else@ivb.edu");

    const myCode = authenticatorApp(mine.secretBase32).generate();

    expect(verifyCode(mine.encrypted, "admin@ivb.edu", myCode)).toBe(true);
    expect(verifyCode(theirs.encrypted, "someone.else@ivb.edu", myCode)).toBe(false);
  });

  it("verifies against the SECRET, not the label — renaming an account cannot lock it out", () => {
    // issuer and label exist only to name the entry in the phone. If they ever started
    // affecting validation, changing a staff member's email address would silently break
    // their second factor.
    const enrolment = createEnrolment("admin@ivb.edu");
    const code = authenticatorApp(enrolment.secretBase32).generate();

    expect(verifyCode(enrolment.encrypted, "renamed@ivb.edu", code)).toBe(true);
  });

  it("refuses malformed input without pretending it is a wrong code", () => {
    const enrolment = createEnrolment("admin@ivb.edu");

    for (const bad of ["", "12345", "1234567", "abcdef", "12 34 5", "٠١٢٣٤٥", "12345a"]) {
      expect(verifyCode(enrolment.encrypted, "admin@ivb.edu", bad), bad).toBe(false);
    }
  });

  it("tolerates the spaces an authenticator app puts in the middle of a code", () => {
    const enrolment = createEnrolment("admin@ivb.edu");
    const code = authenticatorApp(enrolment.secretBase32).generate();
    const spaced = `${code.slice(0, 3)} ${code.slice(3)}`;

    expect(verifyCode(enrolment.encrypted, "admin@ivb.edu", spaced)).toBe(true);
  });

  it("survives a decryptable-looking value that is not ours", () => {
    // A corrupted or foreign column must fail closed, not throw a 500 that tells an
    // attacker they found something.
    expect(verifyCode("\\xdeadbeef", "admin@ivb.edu", "123456")).toBe(false);
    expect(verifyCode("not-even-bytea", "admin@ivb.edu", "123456")).toBe(false);
  });
});

describe("what enrolment produces", () => {
  it("stores the secret encrypted, never in the clear", () => {
    const enrolment = createEnrolment("admin@ivb.edu");

    expect(enrolment.encrypted).not.toContain(enrolment.secretBase32);
    expect(enrolment.encrypted.startsWith("\\x")).toBe(true);

    // Two enrolments of the same account must not collide, or one admin resetting would
    // hand another the same authenticator.
    expect(createEnrolment("admin@ivb.edu").secretBase32).not.toBe(enrolment.secretBase32);
  });

  it("provisions the app with exactly the parameters the server verifies against", () => {
    // The symptom "my authenticator shows a code the server rejects" is what a mismatch
    // here looks like from the outside.
    const uri = new URL(createEnrolment("admin@ivb.edu").provisioningUri.replace("otpauth://", "https://"));

    expect(uri.searchParams.get("algorithm")).toBe(ALGORITHM);
    expect(uri.searchParams.get("digits")).toBe(String(DIGITS));
    expect(uri.searchParams.get("period")).toBe(String(PERIOD));
    expect(uri.searchParams.get("issuer")).toBe("IVB Smart Attendance");
    expect(uri.searchParams.get("secret")).toMatch(/^[A-Z2-7]+=*$/);
  });

  it("issues a secret with enough entropy to be worth encrypting", () => {
    const { secretBase32 } = createEnrolment("admin@ivb.edu");
    // 20 bytes, the RFC 6238 recommendation for SHA1, is 32 base32 characters.
    expect(Secret.fromBase32(secretBase32).bytes.length).toBe(20);
  });
});
