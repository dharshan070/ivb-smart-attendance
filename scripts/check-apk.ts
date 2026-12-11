/**
 * Prove no secret reached the APK.
 *
 *   npm run check:apk                      # scans the release APK, then the debug one
 *   npm run check:apk -- path/to/app.apk
 *
 * `check:bundle` is the same idea for the browser bundle, and it does NOT cover this: an APK
 * is a different artifact, built by a different toolchain, and a value that never reaches the
 * web bundle can still be baked into a native build. The two scanners are deliberately
 * separate and both must pass before anything ships.
 *
 * Everything inside an APK that could hold a string is compressed, so this cannot be a plain
 * byte scan of the file — DEX, resources and assets are all inflated first. The ZIP reader
 * below exists so the check runs anywhere Node runs, with no Android SDK and no dependency.
 *
 * Exit code 1 means something leaked.
 */

import { readFile, stat } from "node:fs/promises";
import { inflateRawSync } from "node:zlib";

import { config } from "dotenv";

config({ path: ".env.local" });

const DEFAULT_APKS = [
  "android/app/build/outputs/apk/release/app-release.apk",
  "android/app/build/outputs/apk/release/app-release-unsigned.apk",
  "android/app/build/outputs/apk/debug/app-debug.apk",
];

/**
 * Every variable whose VALUE must never appear inside the APK.
 *
 * The Face++ pair matters most here. The native layer has no vendor relationship at all — it
 * talks only to IVB, which talks to Megvii — so finding either of these in a build would mean
 * a credential had been handed to sixty student handsets.
 */
const SECRET_VARS = [
  "SUPABASE_SERVICE_ROLE_KEY",
  "IVB_HASH_PEPPER",
  "IVB_TOTP_ENC_KEY",
  "IVB_FACEPP_API_KEY",
  "IVB_FACEPP_API_SECRET",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_ACCESS_KEY_ID",
];

/** Shapes that are secrets whatever their value, and whoever issued them. */
const SECRET_SHAPES = [
  "service_role",
  '"role":"service_role"',
  "sb_secret_",
  "SUPABASE_SERVICE_ROLE_KEY",
  "IVB_HASH_PEPPER",
  "IVB_TOTP_ENC_KEY",
  "IVB_FACEPP_API_SECRET",
];

/**
 * Hosts the app is allowed to be pointed at.
 *
 * A release build that names a laptop on the college LAN would "work" for whoever built it
 * and fail silently for everyone else, so the origin is asserted rather than assumed.
 */
const ALLOWED_ORIGIN_PATTERN = /^https:\/\/[a-z0-9.-]+\.(vercel\.app|edu|edu\.in|ac\.in)(\/|$)/i;

interface Entry {
  name: string;
  data: Buffer;
}

/* ---------------------------------------------------------------------------
   A minimal ZIP reader: central directory -> local headers -> inflate.
   --------------------------------------------------------------------------- */

function readZip(buffer: Buffer): Entry[] {
  // End of central directory: scan backwards for the signature.
  let eocd = -1;
  for (let i = buffer.length - 22; i >= 0 && i > buffer.length - 66_000; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("Not a ZIP archive (no end-of-central-directory record).");

  const count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);

  const entries: Entry[] = [];

  for (let index = 0; index < count; index += 1) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) break;

    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);

    // The ZIP spec mandates forward slashes, and every APK the Android toolchain produces
    // uses them. Some Windows archivers (PowerShell's Compress-Archive among them) write
    // backslashes anyway, and an unnormalised name would make the config lookup below miss
    // and report the file as absent — a confusing failure for a build that was actually fine.
    const name = buffer
      .subarray(offset + 46, offset + 46 + nameLength)
      .toString("utf8")
      .replace(/\\/g, "/");

    // The local header repeats the name and extra fields, and its lengths are the ones that
    // actually locate the data — the central directory's extra length often differs.
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const raw = buffer.subarray(dataStart, dataStart + compressedSize);

    try {
      const data = method === 0 ? raw : inflateRawSync(raw);
      entries.push({ name, data });
    } catch {
      // An entry we cannot inflate is reported rather than skipped silently — a scanner that
      // quietly ignores what it cannot read is worse than no scanner.
      entries.push({ name: `${name} [UNREADABLE]`, data: Buffer.alloc(0) });
    }

    offset += 46 + nameLength + extraLength + commentLength;
  }

  return entries;
}

/* ------------------------------------------------------------------------- */

interface Leak {
  entry: string;
  what: string;
}

async function firstExisting(candidates: string[]): Promise<string | null> {
  for (const candidate of candidates) {
    const found = await stat(candidate).then(
      (info) => info.isFile(),
      () => false,
    );
    if (found) return candidate;
  }
  return null;
}

async function main() {
  const explicit = process.argv[2];
  const apkPath = explicit ?? (await firstExisting(DEFAULT_APKS));

  if (!apkPath) {
    console.error("No APK found. Build one first:\n  cd android && ./gradlew assembleRelease");
    console.error("\nLooked in:");
    for (const candidate of DEFAULT_APKS) console.error(`  ${candidate}`);
    process.exit(1);
  }

  /**
   * Debug artifacts are held to the secret rules but not to the origin rules.
   *
   * A debug APK is SUPPOSED to point at a laptop on the LAN over plaintext http — that is the
   * whole testing workflow. Failing it for that would train whoever runs this to ignore a red
   * FAIL, which is how a real leak gets waved through later. Secrets are still enforced
   * exactly as strictly, because a credential baked into a debug build is on a real handset
   * either way.
   */
  const isDebugArtifact = /[\\/]debug[\\/]/.test(apkPath) || apkPath.endsWith("app-debug.apk");

  const buffer = await readFile(apkPath);
  const entries = readZip(buffer);

  const secrets = SECRET_VARS.map((name) => ({ name, value: (process.env[name] ?? "").trim() }))
    .filter((entry) => entry.value.length >= 12);

  const leaks: Leak[] = [];
  const unreadable: string[] = [];

  for (const entry of entries) {
    if (entry.name.endsWith("[UNREADABLE]")) {
      unreadable.push(entry.name);
      continue;
    }

    // latin1 keeps every byte addressable as a character, so a secret embedded in a binary
    // section (DEX string pool, resources.arsc) is still found.
    const text = entry.data.toString("latin1");

    for (const secret of secrets) {
      if (text.includes(secret.value)) {
        leaks.push({ entry: entry.name, what: `value of ${secret.name}` });
      }
    }
    for (const shape of SECRET_SHAPES) {
      if (text.includes(shape)) {
        leaks.push({ entry: entry.name, what: `the string ${JSON.stringify(shape)}` });
      }
    }
  }

  console.log(`Scanned ${apkPath}`);
  console.log(`  variant: ${isDebugArtifact ? "DEBUG (origin rules relaxed)" : "RELEASE"}`);
  console.log(`  ${entries.length} entries, ${secrets.length} secret value(s) searched for.`);

  if (secrets.length < SECRET_VARS.length) {
    const missing = SECRET_VARS.filter((name) => !secrets.some((s) => s.name === name));
    // Said out loud rather than silently passing: an unset secret is not a checked secret.
    console.log(`  not set locally, so not searched for: ${missing.join(", ")}`);
  }

  /* ---- The origin the shell was built against --------------------------- */

  const configEntry = entries.find((entry) => entry.name === "assets/capacitor.config.json");
  let originProblem: string | null = null;

  if (!configEntry) {
    originProblem = "assets/capacitor.config.json is missing from the APK.";
  } else {
    try {
      // A leading byte-order mark is invisible in every editor and fatal to JSON.parse.
      const text = configEntry.data.toString("utf8").replace(/^﻿/, "");
      const parsed = JSON.parse(text) as {
        server?: { url?: string; cleartext?: boolean };
      };
      const url = parsed.server?.url ?? "";

      console.log(`  origin: ${url}`);

      if (isDebugArtifact) {
        // Said out loud, every time. The one thing that must never pass unnoticed is a
        // RELEASE build that quietly kept a laptop's address from the last test sync.
        if (!ALLOWED_ORIGIN_PATTERN.test(url)) {
          console.log("  (debug build pointed at a test origin — expected, not enforced)");
        }
      } else if (parsed.server?.cleartext) {
        originProblem = "server.cleartext is true — a release build must never allow plaintext.";
      } else if (!ALLOWED_ORIGIN_PATTERN.test(url)) {
        originProblem =
          `server.url ${JSON.stringify(url)} is not an approved https origin. ` +
          "If you last synced for LAN testing, re-run `npx cap sync android` with no IVB_APP_URL " +
          "and rebuild — capacitor.config.json is shared by both variants.";
      }
    } catch {
      originProblem = "assets/capacitor.config.json is not valid JSON.";
    }
  }

  /* ---- Verdict ---------------------------------------------------------- */

  if (unreadable.length > 0) {
    console.error(`\nFAIL: ${unreadable.length} entr(ies) could not be inflated and so were not scanned:`);
    for (const name of unreadable.slice(0, 10)) console.error(`  ${name}`);
    process.exit(1);
  }

  if (leaks.length > 0) {
    console.error("\nFAIL: secrets found inside the APK:");
    for (const leak of leaks) console.error(`  ${leak.entry}\n    contains ${leak.what}`);
    process.exit(1);
  }

  if (originProblem) {
    // Not a leaked secret, but it is the other way an APK ships wrong, and it is equally
    // invisible from the outside once the file is on someone's phone.
    console.error(`\nFAIL: ${originProblem}`);
    process.exit(1);
  }

  console.log(
    isDebugArtifact
      ? "PASS: no secret value and no service_role marker. (Origin not enforced for a debug build.)"
      : "PASS: no secret value, no service_role marker, and an approved https origin.",
  );
}

main().catch((error) => {
  console.error("APK check failed to run:", error);
  process.exit(1);
});
