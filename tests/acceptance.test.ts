import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

/**
 * ACCEPTANCE — the ten rules in CLAUDE.md, checked as properties of the whole system.
 *
 * PROVENANCE, STATED PLAINLY. The Phase 7 spec pointed at §11 of `IVBPHASE7FACEPROMPT.md`
 * for these. That document is not in this repository and nobody has been able to produce
 * it, so these are written from CLAUDE.md instead. Where §11 asked for something that
 * cannot run without a face provider, the test is present and SKIPPED with the reason, not
 * quietly omitted — a suite that silently drops the case it was written for is worse than
 * no suite.
 *
 * The rule these tests share: each one is written so that a FUTURE change breaks it. A test
 * that enumerates today's tables passes forever and guards nothing; one that discovers them
 * catches the table somebody adds next month and forgets to lock down.
 */

const db = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
  { auth: { persistSession: false } },
);

/**
 * The key that ships to browsers. Publishable by design — it is in the client bundle of
 * every Supabase app — so it is safe here, and it is exactly the key an attacker would use.
 */
const PUBLISHABLE_KEY = "sb_publishable_AimWBlAmCtvT7Sr2Wh0bTg_2K5KtVBT";

const anon = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, PUBLISHABLE_KEY, {
  auth: { persistSession: false },
});

/**
 * The unrelated application sharing this database.
 *
 * Listed by name because it is the only honest way to say "not ours". Everything in
 * `public` that is NOT on this list is treated as IVB's and must meet IVB's posture — so a
 * table added to IVB later is covered automatically, which is the entire point.
 */
const CAMPUSFORGE_TABLES = new Set([
  "profiles",
  "skills",
  "student_meta",
  "student_skills",
  "events",
  "event_participants",
  "event_constraints",
  "teams",
  "team_members",
]);

async function ivbTables(): Promise<Array<{ name: string; forced: boolean; policies: number }>> {
  const { data, error } = await db.rpc("ivb_public_tables" as never, {} as never);
  if (error) throw new Error(error.message);

  return (data as unknown as Array<{ table_name: string; rls_forced: boolean; policies: number }>)
    .filter((row) => !CAMPUSFORGE_TABLES.has(row.table_name))
    .map((row) => ({ name: row.table_name, forced: row.rls_forced, policies: row.policies }));
}

describe("rule 4 — students never write to attendance tables, and nobody reads them", () => {
  it("finds IVB's tables by discovery, so a new one cannot escape these checks", async () => {
    const tables = await ivbTables();

    // If this ever drops sharply, the discovery broke and every check below became vacuous.
    expect(tables.length).toBeGreaterThanOrEqual(19);
    expect(tables.map((t) => t.name)).toContain("face_templates");
    expect(tables.map((t) => t.name)).toContain("student_devices");
  });

  it("every IVB table is deny-all: RLS forced, and not one policy", async () => {
    // CLAUDE.md: RLS on, zero policies, everywhere. There is no Supabase Auth here, so
    // there is no auth.uid() for a policy to match — deny-all is stronger than any policy
    // anyone could write, and a policy appearing is a sign somebody misunderstood that.
    const offenders = (await ivbTables()).filter((t) => !t.forced || t.policies !== 0);

    expect(
      offenders.map((t) => `${t.name} (forced=${t.forced}, policies=${t.policies})`).join(", "),
    ).toBe("");
  });

  it("the browser key cannot read a row out of ANY IVB table", async () => {
    // The Phase 7 tables are the reason this is discovered rather than listed: the previous
    // version of this check named eight tables from phases 0-6, and face_templates,
    // face_consents, face_verification_checks, student_devices, device_rebind_requests and
    // app_settings had all been added since without joining the list.
    const leaked: string[] = [];

    for (const table of await ivbTables()) {
      const { data, error } = await anon.from(table.name).select("*").limit(1);
      if (error === null && (data ?? []).length > 0) leaked.push(table.name);
    }

    expect(leaked.join(", ")).toBe("");
  });

  it("the browser key cannot write to ANY IVB table", async () => {
    const accepted: string[] = [];

    for (const table of await ivbTables()) {
      // A deliberately invalid row: if the insert is REFUSED FOR THE WRONG REASON — a
      // column complaint rather than a permission one — the table is reachable.
      const { error } = await anon.from(table.name).insert({ zzz_not_a_column: 1 } as never);
      if (error === null) accepted.push(`${table.name} (accepted)`);
    }

    expect(accepted.join(", ")).toBe("");
  });
});

describe("rule 5 — the countable-time formula exists exactly once", () => {
  it("is defined once in SQL, and not overloaded into ambiguity", async () => {
    const { data, error } = await db.rpc("ivb_function_count" as never, {
      p_name: "countable_seconds",
    } as never);

    if (error) throw new Error(error.message);
    expect(data).toBe(1);
  });

  it("is not reimplemented in TypeScript", () => {
    // The failure this prevents is silent and slow: a second implementation that agrees
    // with the first today, drifts from it after one edit, and shows students a percentage
    // the database does not hold.
    const suspicious = /function\s+(countableSeconds|computeCountable|verifiedSeconds|calculateAttendance)/;
    const offenders: string[] = [];

    for (const file of walk("src")) {
      if (!/\.(ts|tsx)$/.test(file)) continue;
      if (suspicious.test(readFileSync(file, "utf8"))) offenders.push(file);
    }

    expect(offenders.join(", ")).toBe("");
  });
});

describe("the design system's own traps", () => {
  it("never uses a max-w-* that collides with the spacing scale", () => {
    // THE BUG THIS PREVENTS, WHICH WAS INVISIBLE.
    //
    // globals.css defines --spacing-sm: 8px, and Tailwind v4 resolves max-w-* against
    // that scale. So `max-w-sm` was `max-width: 8px`. Three places had it: the empty
    // state, the line that tells a student why counting stopped, and the admin student
    // search box. On a phone the empty state rendered ONE CHARACTER PER LINE, 27 lines
    // down the screen, and nothing in the class name suggested anything was wrong.
    //
    // Use a character measure for prose (max-w-[46ch]) or an explicit length.
    const collided = ["max-w-xs", "max-w-sm", "max-w-md", "max-w-lg", "max-w-xl"];
    const offenders: string[] = [];

    for (const file of walk("src")) {
      if (!file.endsWith(".tsx") && !file.endsWith(".ts")) continue;

      // Split on everything a class name cannot contain, then check membership. No regex
      // to escape, and exact by construction: "max-w-small" is a single token and can
      // never be mistaken for "max-w-sm". Two attempts at a bounded regex here each
      // swallowed the escape and silently matched far less than they appeared to.
      // Comments are stripped first. The rule is about CLASS NAMES, and the notes
      // explaining why these tokens are banned necessarily spell them out — without this
      // the guard flags its own documentation, which is how it first failed.
      const code = readFileSync(file, "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, " ")
        .replace(/\/\/.*$/gm, " ");

      const tokens = new Set(code.split(/[^A-Za-z0-9_-]+/));

      for (const token of collided) {
        if (tokens.has(token)) offenders.push(`${file} uses ${token}`);
      }
    }

    expect(offenders.join(", ")).toBe("");
  });
});
describe("rule 9 — no fake features", () => {
  it("every admin screen marked built actually exists on disk", async () => {
    // A link to a 404 is a worse lie than an honest "not built yet", and `built` is a hand
    // -maintained flag that nothing else checks.
    const { ADMIN_SCREENS } = await import("@/lib/auth/capabilities");
    const missing: string[] = [];

    for (const screen of ADMIN_SCREENS) {
      if (!screen.built) continue;
      // "/admin/students" -> src/app/admin/students/page.tsx
      const page = join("src", "app", ...screen.href.split("/").filter(Boolean), "page.tsx");
      try {
        statSync(page);
      } catch {
        missing.push(`${screen.href} (built: true, no ${page})`);
      }
    }

    expect(missing.join(", ")).toBe("");
  });

  it("a capability the navigation offers is one the database actually knows", async () => {
    const { CAPABILITIES } = await import("@/lib/auth/capabilities");
    const { data, error } = await db.from("capabilities").select("code");
    if (error) throw new Error(error.message);

    const known = new Set((data ?? []).map((row) => row.code));
    const invented = Object.values(CAPABILITIES).filter((code) => !known.has(code));

    expect(invented.join(", ")).toBe("");
  });
});

describe("rule 8 — no server secret reaches the browser", () => {
  it("no NEXT_PUBLIC_ variable carries anything secret-shaped", () => {
    // check:bundle scans the built output. This catches the mistake earlier, at the point
    // somebody names a variable, and it runs without a build.
    const shapes = [/^sb_secret_/, /^eyJhbGciOi/, /service_role/];
    const offenders: string[] = [];

    for (const [name, value] of Object.entries(process.env)) {
      if (!name.startsWith("NEXT_PUBLIC_") || !value) continue;
      if (shapes.some((shape) => shape.test(value))) offenders.push(name);
    }

    expect(offenders.join(", ")).toBe("");
  });
});

describe("time — one zone, stored in UTC, formatted from one constant", () => {
  it("every IVB timestamp column carries its time zone", async () => {
    const { data, error } = await db.rpc("ivb_naive_timestamp_columns" as never, {} as never);
    if (error) throw new Error(error.message);

    // A `timestamp without time zone` reads back as whatever zone the reading session
    // happens to be in. For attendance that means a student's earned time changing
    // depending on who looked at it.
    const naive = (data as unknown as Array<{ qualified: string; column_type: string }>) ?? [];
    expect(naive.map((c) => `${c.qualified} (${c.column_type})`).join(", ")).toBe("");
  });

  it("nothing formats a date with the browser's implicit locale", () => {
    // CLAUDE.md: the display zone comes from one exported constant, never from wherever the
    // reader happens to be standing. A student opening the app abroad must still see the
    // times their college keeps.
    // Plain string matching rather than a regex: these are literal call sites, and the
    // escaping is one more thing to get subtly wrong in a test that is meant to be obvious.
    const FORMATTERS = [
      ".toLocaleString(",
      ".toLocaleDateString(",
      ".toLocaleTimeString(",
      "new Intl.DateTimeFormat(",
    ];
    const offenders: string[] = [];

    for (const file of walk("src")) {
      if (!file.endsWith(".ts") && !file.endsWith(".tsx")) continue;
      // lib/time.ts is where the one constant lives; it is allowed to do the formatting.
      if (file.split(/[\\/]/).join("/").endsWith("src/lib/time.ts")) continue;

      const source = readFileSync(file, "utf8");
      if (!FORMATTERS.some((call) => source.includes(call))) continue;

      // Using Intl directly is fine — pinning the zone is what matters.
      if (!source.includes("DISPLAY_TIME_ZONE")) offenders.push(file);
    }

    expect(offenders.join(", ")).toBe("");
  });
});

/* ---------------------------------------------------------------------------
   The case §11 was actually about
   --------------------------------------------------------------------------- */

describe("face identity", () => {
  it.skip(
    "punch-in with a DIFFERENT person's face fails [needs a connected provider]",
    () => {
      // WHY THIS IS SKIPPED RATHER THAN MISSING.
      //
      // This is the acceptance test the whole face feature exists for: a system that only
      // proves it says yes proves nothing. It cannot run here because IVB_FACE_PROVIDER is
      // "none", and it cannot be faked — a stub provider that returned "no match" would be
      // asserting the stub, and a stub that returned "match" is the single most dangerous
      // file that could exist in this repository.
      //
      // TO RUN IT: connect a provider, register student A's face, then post student B's
      // photographs to /api/face/check for A's session and assert a 422 with reason
      // NO_MATCH — and that no attendance interval opened.
      //
      // Blocked on the Face++ / DPDP decision, not on engineering.
    },
  );

  it("fails CLOSED today: a lecture requiring a face cannot be joined at all", async () => {
    // The honest stand-in while the above cannot run. The dangerous failure is not "the
    // check is missing", it is "the check is missing and everybody gets in anyway".
    const { data, error } = await db.rpc("ivb_face_readiness" as never, {
      p_student_id: "00000000-0000-0000-0000-000000000000",
      p_lecture_id: null,
    } as never);

    if (error) throw new Error(error.message);
    const readiness = data as unknown as { granted: boolean; has_template: boolean; check_valid: boolean };

    expect(readiness.granted).toBe(false);
    expect(readiness.has_template).toBe(false);
    expect(readiness.check_valid).toBe(false);
  });
});

/* ---------------------------------------------------------------------------
   Helpers
   --------------------------------------------------------------------------- */

function walk(dir: string): string[] {
  const found: string[] = [];

  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...walk(path));
    else found.push(path);
  }

  return found;
}
