import "server-only";

import { cookies, headers } from "next/headers";

import { keyedHash, newSessionToken, tokenHash } from "@/lib/crypto";
import { serviceClient } from "@/lib/supabase/service";
import { rpc, type ResolvedSession } from "@/lib/supabase/rpc";

/**
 * Session lifecycle.
 *
 * The cookie holds an OPAQUE token: 256 bits of randomness that decode to nothing. It is
 * not a JWT and it never will be. A token that carries a role or a capability list is a
 * token a revoke cannot reach — an admin flipping a switch off would have to wait for a
 * session to expire before it took effect. Here, the switch takes effect on the very next
 * request, because every request re-resolves permissions from the database.
 */

export const SESSION_COOKIE = "ivb_session";

/** Full sessions last a working day. A guest lecture can run 10:00–17:00. */
export const SESSION_TTL_MINUTES = 12 * 60;

/** A pending-2FA session is a doorway, not a room. It expires fast. */
export const PENDING_2FA_TTL_MINUTES = 5;

export interface RequestFingerprint {
  userAgent: string | null;
  ipHash: string | null;
}

/**
 * The caller's IP, read from the trusted proxy header on the SERVER.
 *
 * Never from the request body, and never from a header the client could invent in a
 * context where no proxy overwrites it. On Vercel, x-forwarded-for is set by the edge and
 * its first entry is the real client. This value is hashed before storage: we need to
 * compare addresses across attempts, never to read them back.
 */
export async function requestFingerprint(): Promise<RequestFingerprint> {
  const headerList = await headers();
  const forwarded = headerList.get("x-forwarded-for");
  const realIp = forwarded?.split(",")[0]?.trim() || headerList.get("x-real-ip") || null;

  return {
    userAgent: headerList.get("user-agent")?.slice(0, 400) ?? null,
    ipHash: realIp ? keyedHash(realIp) : null,
  };
}

/** The raw client IP — for the Phase 6 CIDR check, which needs the address, not a hash. */
export async function clientIp(): Promise<string | null> {
  const headerList = await headers();
  const forwarded = headerList.get("x-forwarded-for");
  return forwarded?.split(",")[0]?.trim() || headerList.get("x-real-ip") || null;
}

/**
 * Issue a session and set the cookie.
 * Returns nothing: the token is written to an httpOnly cookie and is never returned to
 * any caller, so it cannot end up in a log line, a redirect URL, or localStorage.
 */
export async function issueSession(options: {
  principalType: "student" | "faculty";
  principalId: string;
  isPending2fa: boolean;
}): Promise<void> {
  const token = newSessionToken();
  const fingerprint = await requestFingerprint();

  await rpc(serviceClient(), "ivb_create_session", {
    p_principal_type: options.principalType,
    p_principal_id: options.principalId,
    p_token_hash: tokenHash(token),
    p_is_pending_2fa: options.isPending2fa,
    p_user_agent: fingerprint.userAgent,
    p_ip_hash: fingerprint.ipHash,
    p_ttl_minutes: options.isPending2fa ? PENDING_2FA_TTL_MINUTES : SESSION_TTL_MINUTES,
  });

  const store = await cookies();
  store.set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: (options.isPending2fa ? PENDING_2FA_TTL_MINUTES : SESSION_TTL_MINUTES) * 60,
  });
}

/** Promote a pending-2FA session in place, once the code checks out. */
export async function promoteSession(): Promise<boolean> {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (!token) return false;

  const promoted = await rpc(serviceClient(), "ivb_promote_session", {
    p_token_hash: tokenHash(token),
    p_ttl_minutes: SESSION_TTL_MINUTES,
  });

  if (promoted) {
    store.set(SESSION_COOKIE, token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      maxAge: SESSION_TTL_MINUTES * 60,
    });
  }

  return promoted;
}

/**
 * Resolve the current session into a principal, a base_role and a live capability list.
 *
 * One round trip, evaluated against Postgres's clock. Returns null for an expired,
 * revoked, unknown or inactive-principal session — which callers must treat as "not
 * signed in", never as "signed in with nothing allowed".
 */
export async function resolveSession(): Promise<ResolvedSession | null> {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (!token) return null;

  return rpc(serviceClient(), "ivb_resolve_session", { p_token_hash: tokenHash(token) });
}

/** Revoke server-side first, then clear the cookie. Order matters if the clear fails. */
export async function revokeSession(): Promise<void> {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;

  if (token) {
    await serviceClient()
      .from("app_sessions")
      .update({ revoked_at: new Date().toISOString() })
      .eq("token_hash", tokenHash(token))
      .is("revoked_at", null);
  }

  store.delete(SESSION_COOKIE);
}
