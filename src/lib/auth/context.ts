import "server-only";

import { redirect } from "next/navigation";

import { resolveSession } from "@/lib/auth/session";
import type {
  ResolvedProfileFaculty,
  ResolvedProfileStudent,
  ResolvedSession,
} from "@/lib/supabase/rpc";

/**
 * Authorization.
 *
 * DENY BY DEFAULT. Every guard here starts from "no", resolves the session against the
 * database, and only then decides. Nothing a client sends — a header, a cookie field, a
 * body property, a query string — contributes to the decision. There is deliberately no
 * function in this file that accepts a role or a capability as an argument from the caller
 * on the client's behalf.
 */

export interface StudentContext {
  kind: "student";
  sessionId: string;
  studentId: string;
  profile: ResolvedProfileStudent;
  serverTime: string;
}

export interface StaffContext {
  kind: "staff";
  sessionId: string;
  facultyId: string;
  baseRole: "faculty" | "admin";
  /** Resolved fresh from the database on THIS request. Never cached across requests. */
  capabilities: string[];
  profile: ResolvedProfileFaculty;
  serverTime: string;
}

export type AuthContext = StudentContext | StaffContext;

export class AuthError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "AuthError";
  }
}

function toContext(session: ResolvedSession): AuthContext {
  if (session.principal_type === "student") {
    return {
      kind: "student",
      sessionId: session.session_id,
      studentId: session.principal_id,
      profile: session.profile,
      serverTime: session.server_time,
    };
  }
  return {
    kind: "staff",
    sessionId: session.session_id,
    facultyId: session.principal_id,
    baseRole: session.base_role,
    capabilities: session.capabilities,
    profile: session.profile,
    serverTime: session.server_time,
  };
}

/**
 * The raw session, if there is one.
 *
 * A pending-2FA session is returned as-is: the 2FA endpoints need it. Every other guard
 * below rejects it, which is what confines such a session to the 2FA flow and nothing else.
 */
export async function currentSession(): Promise<ResolvedSession | null> {
  return resolveSession();
}

/** Signed in and past 2FA, whoever they are. Throws for API routes. */
export async function requireSession(): Promise<AuthContext> {
  const session = await currentSession();
  if (!session) {
    throw new AuthError(401, "NOT_AUTHENTICATED", "Sign in to continue.");
  }
  if (session.is_pending_2fa) {
    // A doorway, not a room: it can reach the 2FA endpoints and nothing else.
    throw new AuthError(403, "TWO_FACTOR_REQUIRED", "Complete two-factor authentication.");
  }
  return toContext(session);
}

export async function requireStudent(): Promise<StudentContext> {
  const context = await requireSession();
  if (context.kind !== "student") {
    throw new AuthError(403, "FORBIDDEN", "Not available for this account.");
  }
  return context;
}

export async function requireStaff(): Promise<StaffContext> {
  const context = await requireSession();
  if (context.kind !== "staff") {
    throw new AuthError(403, "FORBIDDEN", "Not available for this account.");
  }
  return context;
}

/** Base-role admin only. Used for the things that can manufacture another admin. */
export async function requireAdmin(): Promise<StaffContext> {
  const staff = await requireStaff();
  if (staff.baseRole !== "admin") {
    throw new AuthError(403, "FORBIDDEN", "Administrators only.");
  }
  return staff;
}

/**
 * Hold this capability right now.
 *
 * A base-role admin passes implicitly — resolve_capabilities() returns every code for
 * them, so no special case is needed here. A teacher passes only while the grant is live:
 * revoke it and this same call refuses on their very next request, with no re-login and no
 * waiting for a session to expire.
 */
export async function requireCapability(code: string): Promise<StaffContext> {
  const staff = await requireStaff();
  if (!staff.capabilities.includes(code)) {
    throw new AuthError(403, "FORBIDDEN", "You do not have access to that.");
  }
  return staff;
}

/* ---------------------------------------------------------------------------
   Page guards
   ---------------------------------------------------------------------------
   Server components call these BEFORE rendering anything. A refused request
   redirects during render, so the browser never receives the page markup and never
   receives the data — there is no flash of admin UI to close afterwards.
   --------------------------------------------------------------------------- */

async function guardPage<T extends AuthContext>(load: () => Promise<T>): Promise<T> {
  try {
    return await load();
  } catch (error) {
    if (error instanceof AuthError) {
      if (error.code === "NOT_AUTHENTICATED") redirect("/login");
      if (error.code === "TWO_FACTOR_REQUIRED") redirect("/login/two-factor");
      // Wrong role, or a capability they do not hold: send them to their own front door
      // rather than a dead end. They still learn nothing about what exists elsewhere.
      redirect("/");
    }
    throw error;
  }
}

export function requireStudentPage(): Promise<StudentContext> {
  return guardPage(requireStudent);
}

export function requireStaffPage(): Promise<StaffContext> {
  return guardPage(requireStaff);
}

export function requireAdminPage(): Promise<StaffContext> {
  return guardPage(requireAdmin);
}

export function requireCapabilityPage(code: string): Promise<StaffContext> {
  return guardPage(() => requireCapability(code));
}
