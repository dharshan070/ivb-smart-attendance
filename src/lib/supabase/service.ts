import "server-only";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import { env } from "@/lib/env";
import type { Database } from "@/lib/database.types";

export type ServiceClient = SupabaseClient<Database>;

let cached: ServiceClient | null = null;

/**
 * The service-role Supabase client. Server-only, RLS-bypassing, and the single door
 * through which this application reaches its own tables.
 *
 * WHY EVERYTHING GOES THROUGH HERE
 * --------------------------------
 * Authentication is custom (an opaque session token in an httpOnly cookie), so there is
 * no Supabase JWT for the anon key to present and no auth.uid() for a policy to match.
 * Every IVB table therefore has RLS enabled with no policies at all, and privileges
 * revoked from anon and authenticated. The browser cannot read or write a single row.
 *
 * The consequence is a discipline, not a loophole: every caller of this client has
 * ALREADY resolved the session and derived the principal, and must filter by that
 * principal itself. A query here that forgets its `.eq("student_id", …)` is a data leak
 * no policy will catch for you. Read every query in this codebase with that in mind.
 */
export function serviceClient(): ServiceClient {
  if (cached) return cached;

  cached = createClient<Database>(env.supabaseUrl, env.supabaseServiceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
    global: {
      headers: { "x-application-name": "ivb-smart-attendance" },
    },
  });

  return cached;
}

/**
 * ON "NOW"
 * --------
 * There is deliberately no `serverNow()` helper here, and no TypeScript variable holding
 * the current time that later reaches a stored column.
 *
 * Every attendance mutation runs inside a single PL/pgSQL function that takes its own
 * `now()` from Postgres, inside one transaction. That is what makes the server clock the
 * only clock: the instant written to `last_heartbeat_at` and the instant compared against
 * it are the same reading, taken by the same machine, with no round-trip in between for a
 * drifting edge node to distort. Session expiry is likewise evaluated in SQL
 * (`expires_at > now()`), never by comparing to a JavaScript Date.
 *
 * Where a response needs to tell the client what time the server thinks it is, that value
 * comes back FROM the SQL function in its payload.
 */
