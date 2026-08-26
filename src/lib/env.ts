import "server-only";

/**
 * Server-side configuration.
 *
 * Importing this module from a client component is a build error, courtesy of
 * `server-only`. That is deliberate: the service role key must never be reachable from
 * the browser, and the cheapest way to guarantee that is to make the attempt fail loudly
 * at compile time rather than quietly at runtime.
 *
 * Values are read lazily so that a missing variable surfaces as a clear error on the
 * first request that needs it, rather than crashing an unrelated build step.
 */

function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.trim() === "") {
    throw new Error(
      `Missing required environment variable ${name}. ` +
        `Copy .env.example to .env.local and fill it in.`,
    );
  }
  return value.trim();
}

/**
 * Non-negotiable #8, enforced rather than trusted: nothing that looks like a private key
 * may travel under a NEXT_PUBLIC_ name, because Next.js inlines those into the client
 * bundle. If someone ever "fixes" a config error by adding the prefix, the app refuses to
 * start instead of silently shipping the key to every phone in the lecture hall.
 */
function assertNoPublicSecrets(): void {
  const forbidden = Object.keys(process.env).filter(
    (key) =>
      key.startsWith("NEXT_PUBLIC_") &&
      /(SERVICE_ROLE|SERVICE_KEY|SECRET|PEPPER|PRIVATE_KEY)/i.test(key),
  );
  if (forbidden.length > 0) {
    throw new Error(
      `Refusing to start: ${forbidden.join(", ")} would be inlined into the client bundle. ` +
        `Remove the NEXT_PUBLIC_ prefix — secrets are server-only.`,
    );
  }
}

export const env = {
  /** Public: the project URL is not a secret and appears in every request anyway. */
  get supabaseUrl(): string {
    return required("NEXT_PUBLIC_SUPABASE_URL");
  },

  /**
   * The service role key. Bypasses RLS, so it is the ONLY way this application reaches
   * the attendance tables — and the reason every attendance mutation is server-side.
   */
  get supabaseServiceRoleKey(): string {
    assertNoPublicSecrets();
    return required("SUPABASE_SERVICE_ROLE_KEY");
  },

  /**
   * Keyed-hash pepper. Roll numbers, emails and IP addresses are hashed with this before
   * they are written to login_attempts or to an interval's audit columns, so a database
   * dump does not hand over a roster or a movement log.
   */
  get hashPepper(): string {
    assertNoPublicSecrets();
    return required("IVB_HASH_PEPPER");
  },

  /** 32-byte base64 key used to encrypt TOTP secrets at rest. */
  get totpEncryptionKey(): string {
    assertNoPublicSecrets();
    return required("IVB_TOTP_ENC_KEY");
  },

  get isProduction(): boolean {
    return process.env.NODE_ENV === "production";
  },

  /**
   * Dev-only seeding and dev-only test routes refuse to run unless this is explicitly on.
   * Seed data is never one flag away from production by accident.
   */
  get devToolsEnabled(): boolean {
    return process.env.IVB_ENABLE_DEV_TOOLS === "true" && process.env.NODE_ENV !== "production";
  },
};
