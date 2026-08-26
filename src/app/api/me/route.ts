import { requireSession } from "@/lib/auth/context";
import { json, route } from "@/lib/http";

export const dynamic = "force-dynamic";

/**
 * Who am I, and what does my navigation look like?
 *
 * Derived server-side on every call, never from a cookie claim or a cached token.
 *
 * THIS IS FOR RENDERING ONLY. The capability list here decides which nav items appear.
 * It does not decide anything else: every page re-checks with requireCapabilityPage() and
 * every endpoint with requireCapability(), against resolve_capabilities() on that request.
 * A nav item that is hidden is not an access control, and this response is not one either.
 */
export const GET = route(async () => {
  const context = await requireSession();

  if (context.kind === "student") {
    return json({
      base_role: "student" as const,
      capabilities: [] as string[],
      landing_route: "/student",
      server_time: context.serverTime,
      profile: context.profile,
    });
  }

  return json({
    base_role: context.baseRole,
    capabilities: context.capabilities,
    landing_route: context.baseRole === "admin" ? "/admin" : "/faculty",
    server_time: context.serverTime,
    profile: context.profile,
  });
});
