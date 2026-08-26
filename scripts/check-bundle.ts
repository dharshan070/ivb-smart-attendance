/**
 * Prove no secret reached the browser.
 *
 *   npm run build && npm run check:bundle
 *
 * Next.js inlines any NEXT_PUBLIC_ variable into the client bundle, and it is genuinely
 * easy to "fix" a config error by adding that prefix. src/lib/env.ts refuses to start if a
 * secret-shaped name carries it — this is the second line: it reads the actual built files
 * and looks for the actual secret VALUES.
 *
 * Exit code 1 means something leaked. Wire it into CI ahead of any deploy.
 */

import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";

import { config } from "dotenv";

config({ path: ".env.local" });

/** Directories a browser can fetch from. */
const CLIENT_DIRS = [join(".next", "static")];

/** Every environment variable whose value must never appear in those files. */
const SECRET_VARS = [
  "SUPABASE_SERVICE_ROLE_KEY",
  "IVB_HASH_PEPPER",
  "IVB_TOTP_ENC_KEY",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_ACCESS_KEY_ID",
];

/**
 * Substrings that should never be in a client bundle even if we cannot see the value —
 * a service-role JWT always carries this claim, whatever project issued it.
 */
const SECRET_SHAPES = ['"role":"service_role"', "service_role"];

interface Leak {
  file: string;
  what: string;
}

async function walk(dir: string): Promise<string[]> {
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    return [];
  }

  const files: string[] = [];
  for (const entry of entries) {
    const full = join(dir, entry);
    const info = await stat(full);
    if (info.isDirectory()) files.push(...(await walk(full)));
    else files.push(full);
  }
  return files;
}

async function main() {
  const secrets = SECRET_VARS.map((name) => ({ name, value: (process.env[name] ?? "").trim() }))
    .filter((entry) => entry.value.length >= 12); // too short to search for meaningfully

  const files = (await Promise.all(CLIENT_DIRS.map(walk)))
    .flat()
    .filter((file) => /\.(js|mjs|css|map|json|txt)$/.test(file));

  if (files.length === 0) {
    console.error("No client bundle found. Run `npm run build` first.");
    process.exit(1);
  }

  const leaks: Leak[] = [];

  for (const file of files) {
    const contents = await readFile(file, "utf8").catch(() => "");
    if (contents === "") continue;

    for (const secret of secrets) {
      if (contents.includes(secret.value)) leaks.push({ file, what: `value of ${secret.name}` });
    }
    for (const shape of SECRET_SHAPES) {
      if (contents.includes(shape)) leaks.push({ file, what: `the string ${JSON.stringify(shape)}` });
    }
  }

  // Also refuse a secret-shaped NEXT_PUBLIC_ name, whatever its value.
  const publicSecrets = Object.keys(process.env).filter(
    (key) => key.startsWith("NEXT_PUBLIC_") && /(SERVICE_ROLE|SERVICE_KEY|SECRET|PEPPER|PRIVATE_KEY)/i.test(key),
  );

  console.log(`Scanned ${files.length} client file(s) for ${secrets.length} secret value(s).`);

  if (secrets.length < SECRET_VARS.length) {
    const missing = SECRET_VARS.filter((n) => !secrets.some((s) => s.name === n));
    // Said out loud rather than silently passing: an unset secret is not a checked secret.
    console.log(`  not set, so not searched for: ${missing.join(", ")}`);
  }

  if (publicSecrets.length > 0) {
    console.error(`\nFAIL: secret-shaped NEXT_PUBLIC_ variables: ${publicSecrets.join(", ")}`);
    process.exit(1);
  }

  if (leaks.length > 0) {
    console.error("\nFAIL: secrets found in the client bundle:");
    for (const leak of leaks) console.error(`  ${leak.file}\n    contains ${leak.what}`);
    process.exit(1);
  }

  console.log("PASS: no secret value and no service_role marker in any client file.");
}

main().catch((error) => {
  console.error("Bundle check failed to run:", error);
  process.exit(1);
});
