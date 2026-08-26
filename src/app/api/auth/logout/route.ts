import { revokeSession } from "@/lib/auth/session";
import { json, route } from "@/lib/http";

export const dynamic = "force-dynamic";

/**
 * Revokes the app_sessions row and clears the cookie.
 *
 * Server-side revocation is what makes this real: clearing a cookie alone would leave a
 * still-valid token in anyone's hands who had copied it.
 */
export const POST = route(async () => {
  await revokeSession();
  return json({ status: "OK" as const });
});
