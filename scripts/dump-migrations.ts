/**
 * Write the applied migrations back into supabase/migrations/*.sql.
 *
 * Migrations are applied through the Supabase MCP, which records them in
 * supabase_migrations.schema_migrations. This pulls them into the repository so the
 * schema's history is reviewable in a pull request alongside the code that depends on it —
 * not only inside the platform.
 *
 *   npm run migrations:dump
 */

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { config } from "dotenv";

config({ path: ".env.local" });

import { createClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  throw new Error("NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set in .env.local.");
}

const db = createClient(url, key, { auth: { persistSession: false } });

async function main() {
  const { data, error } = await db.rpc("ivb_export_migrations");
  if (error) throw new Error(error.message);

  const rows = data as unknown as Array<{ version: string; name: string; statements: string[] }>;
  const directory = join(process.cwd(), "supabase", "migrations");
  await mkdir(directory, { recursive: true });

  for (const row of rows) {
    const file = join(directory, `${row.version}_${row.name}.sql`);
    await writeFile(file, `${row.statements.join(";\n\n")};\n`, "utf8");
    console.log(`  ${row.version}_${row.name}.sql`);
  }

  console.log(`\n${rows.length} migration(s) written to supabase/migrations/`);
}

main().catch((error) => {
  console.error("Dump failed:", error instanceof Error ? error.message : error);
  process.exit(1);
});
