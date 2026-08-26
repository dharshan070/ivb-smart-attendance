import { NextResponse, type NextRequest } from "next/server";

import { tokenHash } from "@/lib/crypto";
import { SESSION_COOKIE } from "@/lib/auth/session";
import { serviceClient } from "@/lib/supabase/service";
import { rpc } from "@/lib/supabase/rpc";

/**
 * The deny-by-default gate (Next.js 16 "proxy", formerly "middleware").
 *
 * Resolves session -> principal -> base_role -> capabilities against the database on
 * EVERY request. (Next.js 16 runs the proxy on the Node.js runtime unconditionally, which
 * is what lets it reach the database at all.) Nothing is read from the cookie except an
 * opaque token; the cookie carries no role and no capability list, so there is nothing in
 * it to forge.
 *
 * This is the OUTER gate, not the only one. Every page re-checks with a page guard and
 * every endpoint re-checks with requireCapability(). The proxy is what stops a request
 * early; it is not what makes the decision safe. Its real value is that a route added
 * later which FORGETS its guard is still not reachable unauthenticated.
 *
 * ON RESOLVING TWICE: an authenticated API call resolves the session here and again in the
 * handler. That is deliberate. The alternative — passing the resolved principal down in a
 * request header — would mean a route trusting a header, and a single path where the proxy
 * failed to overwrite a client-supplied one would become an authentication bypass. The
 * cost of not doing that is one extra lookup on a unique index; the cost of doing it is
 * the whole system.
 */
export const config = {
  matcher: [
    // Everything except Next internals and static files.
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|woff2?)$).*)",
  ],
};

/** Reachable with no session at all. */
const PUBLIC_PATHS = new Set<string>([
  "/",
  "/login",
  "/login/set-secret",
  // Where a student lands when their device is refused. They have no session — being
  // refused is precisely what stopped one being issued — so this cannot sit behind the
  // gate. It renders nothing but the state of their own pending request.
  "/login/device",
  "/api/auth/login",
  "/api/auth/set-secret",
  "/api/auth/device-status",
  "/api/auth/logout",
]);

/** The only things a pending-2FA session may touch. It is a doorway, not a room. */
const PENDING_2FA_PATHS = new Set<string>([
  "/login/two-factor",
  "/api/auth/2fa/enrol",
  "/api/auth/2fa/verify",
  "/api/auth/logout",
]);

const ROLE_PREFIXES: Array<{ prefix: string; allow: (baseRole: string) => boolean }> = [
  { prefix: "/student", allow: (role) => role === "student" },
  { prefix: "/faculty", allow: (role) => role === "faculty" || role === "admin" },
  // /admin is base-role admin only. A teacher with granted capabilities keeps their own
  // front door at /faculty and reaches granted screens from the "Admin tools" group there.
  { prefix: "/admin", allow: (role) => role === "admin" },
];

function isApi(pathname: string): boolean {
  return pathname.startsWith("/api/");
}

function refuse(request: NextRequest, pathname: string, to: string): NextResponse {
  if (isApi(pathname)) {
    // No page markup, no data, no hint about what exists at that path.
    return NextResponse.json(
      { error: "FORBIDDEN", message: "Not available for this account." },
      { status: 403, headers: { "Cache-Control": "no-store" } },
    );
  }
  return NextResponse.redirect(new URL(to, request.url));
}

export default async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  const token = request.cookies.get(SESSION_COOKIE)?.value;
  const session = token
    ? await rpc(serviceClient(), "ivb_resolve_session", { p_token_hash: tokenHash(token) }).catch(() => null)
    : null;

  // ---- Pending 2FA ------------------------------------------------------
  // Checked BEFORE the public-path shortcut, so a half-authenticated admin cannot wander
  // back to /login and sit in an ambiguous state.
  if (session?.is_pending_2fa) {
    if (PENDING_2FA_PATHS.has(pathname)) return NextResponse.next();
    return refuse(request, pathname, "/login/two-factor");
  }

  if (PUBLIC_PATHS.has(pathname)) {
    // Already signed in and asking for the login page: send them where they belong.
    if (session && pathname.startsWith("/login")) {
      return NextResponse.redirect(new URL(session.landing_route, request.url));
    }
    return NextResponse.next();
  }

  if (!session) {
    return isApi(pathname)
      ? NextResponse.json(
          { error: "NOT_AUTHENTICATED", message: "Sign in to continue." },
          { status: 401, headers: { "Cache-Control": "no-store" } },
        )
      : NextResponse.redirect(new URL("/login", request.url));
  }

  const rule = ROLE_PREFIXES.find((candidate) => pathname.startsWith(candidate.prefix));
  if (rule && !rule.allow(session.base_role)) {
    return refuse(request, pathname, session.landing_route);
  }

  return NextResponse.next();
}
