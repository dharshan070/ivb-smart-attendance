/**
 * Secret policies.
 *
 * Client-safe so the set-secret form can give live feedback, but the server re-runs every
 * one of these checks. Front-end validation is a courtesy; it is never the enforcement.
 */

export interface PolicyResult {
  ok: boolean;
  /** Shown directly to the person setting the secret. Say what to change, not what failed. */
  message?: string;
}

/* ---------------------------------------------------------------------------
   Student PIN — 4 to 6 digits
   --------------------------------------------------------------------------- */

function isAllSameDigit(pin: string): boolean {
  return new Set(pin).size === 1;
}

function isSequential(pin: string): boolean {
  let ascending = true;
  let descending = true;
  for (let i = 1; i < pin.length; i += 1) {
    const step = pin.charCodeAt(i) - pin.charCodeAt(i - 1);
    if (step !== 1) ascending = false;
    if (step !== -1) descending = false;
  }
  return ascending || descending;
}

/**
 * @param rollNumber the student's own roll number — a PIN that is a substring of it is
 *        the first thing anyone standing behind them in a queue would try.
 */
export function validatePin(pin: string, rollNumber: string): PolicyResult {
  if (!/^\d{4,6}$/.test(pin)) {
    return { ok: false, message: "Your PIN must be 4 to 6 digits." };
  }
  if (isAllSameDigit(pin)) {
    return { ok: false, message: "Choose a PIN that is not the same digit repeated." };
  }
  if (isSequential(pin)) {
    return { ok: false, message: "Choose a PIN that is not a run of consecutive digits." };
  }
  if (rollNumber.replace(/\D/g, "").includes(pin)) {
    return { ok: false, message: "Choose a PIN that does not appear inside your roll number." };
  }
  return { ok: true };
}

/* ---------------------------------------------------------------------------
   Staff password — 10 characters for faculty, 12 for admin
   --------------------------------------------------------------------------- */

export const FACULTY_PASSWORD_MIN = 10;
export const ADMIN_PASSWORD_MIN = 12;

/**
 * A short deny-list of the passwords that actually get tried first. This is not a
 * substitute for a breach corpus — it is the cheap 90%. If this system ever moves to
 * Supabase Auth for staff, turn on its HaveIBeenPwned check and delete this list.
 */
const COMMON_PASSWORDS = new Set([
  "password", "password1", "password123", "passw0rd", "p@ssword", "p@ssw0rd",
  "123456", "1234567", "12345678", "123456789", "1234567890", "12345678910",
  "qwerty", "qwerty123", "qwertyuiop", "asdfghjkl", "1q2w3e4r", "1qaz2wsx",
  "iloveyou", "letmein", "welcome", "welcome123", "admin", "admin123", "administrator",
  "abc123", "abcd1234", "monkey", "dragon", "sunshine", "princess", "football",
  "college", "college123", "student", "student123", "teacher", "teacher123",
  "faculty", "faculty123", "attendance", "attendance123", "changeme", "changeme123",
  "india123", "bharat123", "chennai123", "mumbai123", "delhi123",
]);

export function validatePassword(password: string, minimum: number): PolicyResult {
  if (password.length < minimum) {
    return { ok: false, message: `Your password must be at least ${minimum} characters.` };
  }
  if (password.length > 200) {
    return { ok: false, message: "That password is too long." };
  }

  const normalised = password.toLowerCase().trim();
  if (COMMON_PASSWORDS.has(normalised)) {
    return { ok: false, message: "That password is too common. Choose something else." };
  }
  if (/^(.)\1+$/.test(password)) {
    return { ok: false, message: "Choose a password that is not one repeated character." };
  }
  if (isSequential(password) && password.length < 20) {
    return { ok: false, message: "Choose a password that is not a run of consecutive characters." };
  }

  return { ok: true };
}

export function minimumPasswordLength(baseRole: string): number {
  return baseRole === "admin" ? ADMIN_PASSWORD_MIN : FACULTY_PASSWORD_MIN;
}
