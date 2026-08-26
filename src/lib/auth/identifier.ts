/**
 * Identifier format detection.
 *
 * One field on the login page holds either a roll number or an email. The format decides
 * WHICH TABLE we look in, and nothing else.
 *
 * It must never influence the authorization decision. What a person is allowed to do comes
 * from the database row the lookup resolved to — base_role on the faculty row, or the fact
 * that the row is in `students`. If format ever became an input to authorization, typing
 * an email would be a claim about who you are rather than a hint about where to look.
 */

export type IdentifierKind = "email" | "roll_number";

/**
 * Deliberately loose. A stricter pattern only changes which of two sealed branches a bad
 * input takes, and both branches end at the same generic "Invalid credentials."
 */
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normaliseIdentifier(raw: string): string {
  return raw.trim().toLowerCase();
}

export function detectIdentifierKind(identifier: string): IdentifierKind {
  return EMAIL_PATTERN.test(normaliseIdentifier(identifier)) ? "email" : "roll_number";
}

/**
 * Client-side hint for the secret field's label, based purely on the SHAPE of what has
 * been typed. It performs no lookup, so it cannot leak whether an account exists.
 */
export function secretLabelFor(identifier: string): string {
  if (identifier.trim() === "") return "PIN or Password";
  return detectIdentifierKind(identifier) === "email" ? "Password" : "PIN";
}
