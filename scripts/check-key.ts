/**
 * Does the configured service key actually work?
 *
 *   npm run check:key
 *
 * Written as a script rather than a one-liner because it is the check you want BEFORE
 * pushing a new key to production — and the one you want again the day someone rotates it.
 * It proves the two things the application depends on: that the key bypasses RLS, and that
 * it can call a database function.
 */

import { config } from "dotenv";

config({ path: ".env.local" });

import { createClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!url || !key) {
  console.error("NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must both be set.");
  process.exit(1);
}

const kind = key.startsWith("sb_secret_")
  ? "new-style secret key"
  : key.startsWith("eyJ")
    ? "legacy service_role JWT"
    : "unrecognised";

const db = createClient(url, key, { auth: { persistSession: false } });

async function main() {
  console.log(`Key: ${kind}, ${key!.length} characters\n`);

  let ok = true;

  // A table with RLS enabled and zero policies. Only a key that bypasses RLS reads it.
  const { count, error: readError } = await db
    .from("students")
    .select("id", { count: "exact", head: true });

  if (readError) {
    ok = false;
    console.log(`  FAIL  read a locked-down table — ${readError.message}`);
  } else {
    console.log(`  PASS  read a locked-down table — ${count} students, RLS bypassed`);
  }

  // An RPC, which is how the whole application talks to the database.
  const { data, error: rpcError } = await db.rpc("countable_seconds", {
    p_start: "2026-09-01T10:00:00+05:30",
    p_end: "2026-09-01T17:00:00+05:30",
    p_lunch_start: "2026-09-01T13:00:00+05:30",
    p_lunch_end: "2026-09-01T14:00:00+05:30",
  });

  if (rpcError) {
    ok = false;
    console.log(`  FAIL  call a database function — ${rpcError.message}`);
  } else if (data !== 21600) {
    ok = false;
    console.log(`  FAIL  call a database function — got ${data}s, expected 21600s`);
  } else {
    console.log(`  PASS  call a database function — ${data}s for the reference lecture`);
  }

  console.log(ok ? "\nThis key works. Safe to push.\n" : "\nThis key does NOT work. Do not push it.\n");
  process.exit(ok ? 0 : 1);
}

main().catch((error) => {
  console.error("Check failed to run:", error);
  process.exit(1);
});
