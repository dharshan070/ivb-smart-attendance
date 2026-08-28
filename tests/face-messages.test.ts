import { describe, expect, it, vi } from "vitest";

/**
 * What a student is told when a face check fails.
 *
 * WHY THIS SUITE EXISTS. Face verification was switched on in production against
 * credentials that did not work. The adapter returned NOT_CONFIGURED, which had no case in
 * faceFailureMessage, so it fell through to the default: "That did not work. Try again, or
 * ask the department office for help."
 *
 * Both halves of that were wrong. Retrying could never work, and nobody at the department
 * office can fix a server credential. A student stood there tapping a button that could not
 * succeed, and the message pointed them at people who could not help.
 *
 * The rule these tests hold: a failure that is OUR fault must say so, must not tell the
 * student to try again, and must not send them to the office.
 */

vi.doMock("server-only", () => ({}));

const { faceFailureMessage } = await import("@/lib/verification/face/probe");

/** Reasons the student cannot do anything about. */
const OUR_FAULT = ["NOT_CONFIGURED", "PROVIDER_ERROR"] as const;

/** Reasons the student genuinely can act on by taking a better photograph. */
const THEIR_PHOTO = ["NO_FACE_DETECTED", "MULTIPLE_FACES", "POOR_QUALITY"] as const;

describe("failure messages", () => {
  it("never leaves a reason on the generic default", () => {
    const generic = faceFailureMessage("SOMETHING_NOBODY_HAS_SEEN");

    for (const reason of [
      ...OUR_FAULT,
      ...THEIR_PHOTO,
      "LIVENESS_FAILED",
      "SESSION_EXPIRED",
      "PROVIDER_BUSY",
      "NO_MATCH",
    ]) {
      expect(faceFailureMessage(reason), reason).not.toBe(generic);
    }
  });

  it("owns the failures that are ours, and does not send the student away", () => {
    for (const reason of OUR_FAULT) {
      const message = faceFailureMessage(reason);

      // Says whose fault it is.
      expect(message, reason).toMatch(/not (with )?you|on us|our setup/i);

      // Does not DIRECT them to people who cannot fix a server credential. Mentioning the
      // office to say there is nothing to fix there is fine — better than silence, because
      // it stops a wasted walk. Being told to "ask the department office" is not.
      expect(message, reason).not.toMatch(/ask the department office/i);
    }
  });

  it("does not tell a student to retry something that cannot succeed", () => {
    // PROVIDER_ERROR may be transient, so "try again" is honest there. A missing credential
    // is not transient, and asking someone to try again is just wasting their time.
    expect(faceFailureMessage("NOT_CONFIGURED")).not.toMatch(/try again/i);
    expect(faceFailureMessage("NOT_CONFIGURED")).toMatch(/nothing you can do|tell the faculty/i);
  });

  it("still blames the photograph when the photograph really is the problem", () => {
    for (const reason of THEIR_PHOTO) {
      expect(faceFailureMessage(reason), reason).toMatch(/try again/i);
    }
  });

  it("never calls a busy provider a failed face", () => {
    // Sixty students at 10:00 on a 3-per-second free tier will all see this. Telling them
    // they look like impostors because we are queueing is the worst thing it could say.
    const busy = faceFailureMessage("PROVIDER_BUSY");

    expect(busy).toMatch(/busy/i);
    expect(busy).toMatch(/not a problem with your face/i);
  });

  it("does not accuse a student of not matching when nothing was compared", () => {
    for (const reason of OUR_FAULT) {
      expect(faceFailureMessage(reason), reason).not.toMatch(/did not match/i);
    }
  });
});
