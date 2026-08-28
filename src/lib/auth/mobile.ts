/**
 * "Is this a phone?" — answered from the User-Agent, with everything that implies.
 *
 * WHAT THIS IS WORTH, STATED ONCE AND PROPERLY.
 *
 * The User-Agent is a string the browser chooses to send. Any student can change it from
 * their phone's developer tools, or from Chrome's device-emulation menu, in about two
 * clicks. This is therefore a guard against the CASUAL case — a class opening the site on
 * the lab desktops — and it is not a control a determined student cannot walk past. It must
 * never be described in code, comments, or UI copy as if it were.
 *
 * It is also not a verification method, and deliberately does not join the chain: the chain
 * decides whether time accrues, and a value the client picks has no business in that
 * decision. This runs at SIGN-IN only, where the worst it can do is make somebody move to
 * a different device.
 *
 * The real answer to "is the right person present" is FACE. This is a convenience for an
 * administrator who wants the lab machines out of the picture.
 */

/**
 * Deliberately conservative: match what is unambiguously a handheld, and treat everything
 * else as a desktop.
 *
 * Getting it wrong in this direction turns a student away who could have signed in, which
 * they can see and complain about immediately. Getting it wrong in the other direction
 * silently defeats the setting the administrator switched on.
 */
const HANDHELD = /\b(Android|iPhone|iPod|Windows Phone|IEMobile|BlackBerry|BB10|Opera Mini)\b|Mobile Safari|\bMobi\b/i;

/**
 * iPad, and the reason this function has a comment longer than its body.
 *
 * Since iPadOS 13, Safari on iPad reports itself as "Macintosh; Intel Mac OS X" by default.
 * There is no reliable server-side way to tell that apart from a MacBook — the usual trick
 * (checking for touch support) is client-side, and a client-supplied "I am a tablet" flag
 * would be exactly the kind of self-certification this codebase refuses everywhere else.
 *
 * So an iPad in default mode is treated as a desktop and refused. That is the honest
 * failure: the setting is called "may only sign in from a phone", and an administrator who
 * turns it on should be told plainly that iPads are caught by it. An older iPad that still
 * announces itself is matched here.
 */
const DECLARED_TABLET = /\biPad\b/i;

export function isHandheldUserAgent(userAgent: string | null | undefined): boolean {
  const value = userAgent?.trim();
  if (!value) {
    // No User-Agent at all is not a phone. It is a script, or a browser that stripped it —
    // and a setting that refuses desktops must fail closed against both.
    return false;
  }

  return HANDHELD.test(value) || DECLARED_TABLET.test(value);
}

/**
 * What to tell a student who has been turned away.
 *
 * It names the setting rather than the detection, because "your user-agent did not match"
 * is not something a student can act on, and because the administrator can turn it off.
 */
export const MOBILE_ONLY_MESSAGE =
  "Attendance can only be taken from a phone. Sign in on your own phone instead — " +
  "if you are already on one, ask the department office, because this is a setting they control.";
