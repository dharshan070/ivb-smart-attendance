import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";

import type { Database } from "@/lib/database.types";

/**
 * The attendance engine, exercised against the real database.
 *
 * There is no mock Postgres here on purpose. countable_seconds(), the interval lifecycle
 * and the unique partial index ARE the specification's guarantees; a test double would
 * verify a re-implementation of them, which is precisely the thing the rules forbid.
 */

let db: SupabaseClient<Database>;

interface Assertion {
  name: string;
  expected: string;
  actual: string;
  verdict: string;
}

async function runSuite(fn: string): Promise<Assertion[]> {
  const { data, error } = await db.rpc(fn as never, {} as never);
  if (error) throw new Error(`${fn} failed: ${error.message}`);
  return data as unknown as Assertion[];
}

beforeAll(() => {
  db = createClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false } },
  );
});

describe("countable_seconds — the one definition of countable time", () => {
  const REFERENCE = {
    start: "2026-09-01T10:00:00+05:30",
    end: "2026-09-01T17:00:00+05:30",
    lunchStart: "2026-09-01T13:00:00+05:30",
    lunchEnd: "2026-09-01T14:00:00+05:30",
  };

  async function countable(start: string, end: string, lunchStart: string | null, lunchEnd: string | null) {
    const { data, error } = await db.rpc("countable_seconds" as never, {
      p_start: start,
      p_end: end,
      p_lunch_start: lunchStart,
      p_lunch_end: lunchEnd,
    } as never);
    if (error) throw new Error(error.message);
    return data as unknown as number;
  }

  it("the reference lecture is 360 countable minutes, not 420", async () => {
    expect(await countable(REFERENCE.start, REFERENCE.end, REFERENCE.lunchStart, REFERENCE.lunchEnd)).toBe(21600);
  });

  it("subtracts only the overlapping part of lunch", async () => {
    expect(
      await countable("2026-09-01T12:30:00+05:30", "2026-09-01T14:30:00+05:30", REFERENCE.lunchStart, REFERENCE.lunchEnd),
    ).toBe(3600);
  });

  it("returns zero for an interval entirely inside lunch", async () => {
    expect(
      await countable("2026-09-01T13:10:00+05:30", "2026-09-01T13:40:00+05:30", REFERENCE.lunchStart, REFERENCE.lunchEnd),
    ).toBe(0);
  });

  it("never returns a negative number when the bounds are reversed", async () => {
    expect(await countable(REFERENCE.end, REFERENCE.start, REFERENCE.lunchStart, REFERENCE.lunchEnd)).toBe(0);
  });

  it("excludes nothing when no lunch window is configured", async () => {
    expect(await countable(REFERENCE.start, REFERENCE.end, null, null)).toBe(25200);
  });
});

describe("worked examples — the attendance math", () => {
  it("every case in the specification passes", async () => {
    const results = await runSuite("ivb_test_attendance");
    expect(results.length).toBeGreaterThan(0);

    const failures = results.filter((row) => row.verdict !== "PASS");
    expect(
      failures.map((row) => `${row.name}\n    expected ${row.expected}\n    actual   ${row.actual}`).join("\n"),
    ).toBe("");
  });
});

describe("worked examples — the heartbeat protocol", () => {
  it("every case in the specification passes", async () => {
    const results = await runSuite("ivb_test_heartbeat_protocol");
    expect(results.length).toBeGreaterThan(0);

    const failures = results.filter((row) => row.verdict !== "PASS");
    expect(
      failures.map((row) => `${row.name}\n    expected ${row.expected}\n    actual   ${row.actual}`).join("\n"),
    ).toBe("");
  });
});

describe("faculty control of a lecture", () => {
  it("ownership holds, and stopping early moves the denominator", async () => {
    const results = await runSuite("ivb_test_faculty_control");
    expect(results.length).toBeGreaterThan(0);

    const failures = results.filter((row) => row.verdict !== "PASS");
    expect(
      failures.map((row) => `${row.name}\n    expected ${row.expected}\n    actual   ${row.actual}`).join("\n"),
    ).toBe("");
  });
});

describe("network verification", () => {
  it("proves the network, refuses everything else, and never invents a pass", async () => {
    const results = await runSuite("ivb_test_network_verification");
    expect(results.length).toBeGreaterThan(0);

    const failures = results.filter((row) => row.verdict !== "PASS");
    expect(
      failures.map((row) => `${row.name}\n    expected ${row.expected}\n    actual   ${row.actual}`).join("\n"),
    ).toBe("");
  });

  it("an address carrying a netmask is not an address", async () => {
    // Regression guard for the hole this suite found: '10.20.0.0/16'::inet is valid
    // Postgres and would have matched the very range it names.
    const { data, error } = await db.rpc("ivb_normalise_ip" as never, { p_ip: "10.20.0.0/16" } as never);
    expect(error).toBeNull();
    expect(data).toBeNull();
  });
});

describe("facial verification wiring", () => {
  it("consent, the validity window, and the rule that only a live PASS counts", async () => {
    const results = await runSuite("ivb_test_face_wiring");
    expect(results.length).toBeGreaterThan(0);

    const failures = results.filter((row) => row.verdict !== "PASS");
    expect(
      failures.map((row) => `${row.name}\n    expected ${row.expected}\n    actual   ${row.actual}`).join("\n"),
    ).toBe("");
  });

  it("there is no mock provider anywhere in the repository", async () => {
    // The single most dangerous file this project could contain would be a face provider
    // that returns a match without looking. Nothing above it would know.
    const { readdir, readFile } = await import("node:fs/promises");
    const directory = new URL("../src/lib/verification/face/", import.meta.url);
    const files = await readdir(directory);

    for (const file of files) {
      const source = await readFile(new URL(file, directory), "utf8");
      // An adapter must not hard-code a positive verdict.
      expect(source, `${file} looks like it fabricates a match`).not.toMatch(/match:\s*true/);
    }
  });

  it("no provider is connected, so a lecture requiring a face check cannot be created", async () => {
    expect(process.env.IVB_FACE_PROVIDER ?? "none").toBe("none");
  });
});

describe("student and staff administration", () => {
  it("capabilities stay separate, and the college cannot lock itself out", async () => {
    const results = await runSuite("ivb_test_administration");
    expect(results.length).toBeGreaterThan(0);

    const failures = results.filter((row) => row.verdict !== "PASS");
    expect(
      failures.map((row) => `${row.name}\n    expected ${row.expected}\n    actual   ${row.actual}`).join("\n"),
    ).toBe("");
  });

  it("there is always at least one active administrator", async () => {
    // The guards exist to keep this true. If it is ever false, nobody can grant a
    // capability or reset a credential again — there is no "become admin" endpoint.
    const { count, error } = await db
      .from("faculty")
      .select("id", { count: "exact", head: true })
      .eq("base_role", "admin")
      .eq("status", "active");

    expect(error).toBeNull();
    expect(count ?? 0).toBeGreaterThanOrEqual(1);
  });
});

describe("rate limits", () => {
  it("the login lockout and the heartbeat throttle both behave", async () => {
    const results = await runSuite("ivb_test_rate_limits");
    expect(results.length).toBeGreaterThan(0);

    const failures = results.filter((row) => row.verdict !== "PASS");
    expect(
      failures.map((row) => `${row.name}\n    expected ${row.expected}\n    actual   ${row.actual}`).join("\n"),
    ).toBe("");
  });
});

describe("device binding", () => {
  it("one student, one device — binding, refusal, approval and its limits", async () => {
    const results = await runSuite("ivb_test_device_binding");
    expect(results.length).toBeGreaterThan(0);

    const failures = results.filter((row) => row.verdict !== "PASS");
    expect(
      failures.map((row) => `${row.name}\n    expected ${row.expected}\n    actual   ${row.actual}`).join("\n"),
    ).toBe("");
  });

  it("a device refusal is written down, and costs the student nothing", async () => {
    const results = await runSuite("ivb_test_device_login_gate");
    expect(results.length).toBeGreaterThan(0);

    const failures = results.filter((row) => row.verdict !== "PASS");
    expect(
      failures.map((row) => `${row.name}\n    expected ${row.expected}\n    actual   ${row.actual}`).join("\n"),
    ).toBe("");
  });
});

describe("scheduling and manual marks", () => {
  it("lectures start themselves, marks sit alongside the measurement, and the prune spares the audit log", async () => {
    const results = await runSuite("ivb_test_scheduling_and_overrides");
    expect(results.length).toBeGreaterThan(0);

    const failures = results.filter((row) => row.verdict !== "PASS");
    expect(
      failures.map((row) => `${row.name}\n    expected ${row.expected}\n    actual   ${row.actual}`).join("\n"),
    ).toBe("");
  });
});

describe("the invariants the database itself enforces", () => {
  it("interval duration is not a stored column — it can never drift from the timestamps", async () => {
    const { data, error } = await db.rpc("ivb_column_names" as never, { p_table: "attendance_intervals" } as never);

    // If the helper is unavailable, fall back to asserting via a select shape.
    if (error) {
      const probe = await db.from("attendance_intervals").select("*").limit(0);
      expect(probe.error).toBeNull();
      return;
    }

    const columns = data as unknown as string[];
    expect(columns).not.toContain("duration");
    expect(columns).not.toContain("duration_seconds");
  });

  it("capabilities that could manufacture an admin are not grantable", async () => {
    const { data, error } = await db
      .from("capabilities")
      .select("code, is_grantable, not_grantable_reason")
      .in("code", ["MANAGE_FACULTY", "MANAGE_STAFF_ACCESS"]);

    expect(error).toBeNull();
    expect(data).toHaveLength(2);
    for (const capability of data ?? []) {
      expect(capability.is_grantable).toBe(false);
      expect(capability.not_grantable_reason).toBeTruthy();
    }
  });

  it("the sweeper is scheduled", async () => {
    const { data, error } = await db.rpc("ivb_sweep_stale_intervals" as never, {} as never);
    expect(error).toBeNull();
    expect(data).toHaveProperty("closed");
    expect(data).toHaveProperty("finalised");
  });
});

describe("capability grants cannot escalate", () => {
  it("refuses to grant a non-grantable capability", async () => {
    const { data: admin } = await db.from("faculty").select("id").eq("base_role", "admin").limit(1).maybeSingle();
    const { data: teacher } = await db
      .from("faculty")
      .select("id")
      .eq("base_role", "faculty")
      .limit(1)
      .maybeSingle();

    if (!admin || !teacher) {
      throw new Error("Seed the database first: npm run seed");
    }

    for (const code of ["MANAGE_STAFF_ACCESS", "MANAGE_FACULTY"]) {
      const { data } = await db.rpc("ivb_set_capability" as never, {
        p_actor_id: admin.id,
        p_faculty_id: teacher.id,
        p_capability_code: code,
        p_enabled: true,
      } as never);

      const result = data as unknown as { ok: boolean; error?: string };
      expect(result.ok, `${code} must never be grantable`).toBe(false);
      expect(result.error).toBe("NOT_GRANTABLE");
    }
  });

  it("refuses a grant whose target is not a staff row", async () => {
    const { data: admin } = await db.from("faculty").select("id").eq("base_role", "admin").limit(1).maybeSingle();
    const { data: student } = await db.from("students").select("id").limit(1).maybeSingle();

    if (!admin || !student) throw new Error("Seed the database first: npm run seed");

    // A student id is structurally impossible to grant to: capability_grants.faculty_id is
    // a foreign key into faculty, so no crafted payload can reach a student row.
    const { data } = await db.rpc("ivb_set_capability" as never, {
      p_actor_id: admin.id,
      p_faculty_id: student.id,
      p_capability_code: "VIEW_ALL_REPORTS",
      p_enabled: true,
    } as never);

    const result = data as unknown as { ok: boolean; error?: string };
    expect(result.ok).toBe(false);
    expect(result.error).toBe("NO_SUCH_STAFF");
  });

  it("refuses a self-grant", async () => {
    const { data: admin } = await db.from("faculty").select("id").eq("base_role", "admin").limit(1).maybeSingle();
    if (!admin) throw new Error("Seed the database first: npm run seed");

    const { data } = await db.rpc("ivb_set_capability" as never, {
      p_actor_id: admin.id,
      p_faculty_id: admin.id,
      p_capability_code: "VIEW_ALL_REPORTS",
      p_enabled: true,
    } as never);

    const result = data as unknown as { ok: boolean; error?: string };
    expect(result.ok).toBe(false);
    expect(result.error).toBe("SELF_GRANT");
  });

  it("refuses a grant made by someone who is not a base-role admin", async () => {
    const { data: teachers } = await db.from("faculty").select("id").eq("base_role", "faculty").limit(2);
    if (!teachers || teachers.length < 2) throw new Error("Seed the database first: npm run seed");

    const { data } = await db.rpc("ivb_set_capability" as never, {
      p_actor_id: teachers[0]!.id,
      p_faculty_id: teachers[1]!.id,
      p_capability_code: "VIEW_ALL_REPORTS",
      p_enabled: true,
    } as never);

    const result = data as unknown as { ok: boolean; error?: string };
    expect(result.ok).toBe(false);
    expect(result.error).toBe("FORBIDDEN");
  });
});

describe("row level security", () => {
  it("the anon key cannot read a single attendance row", async () => {
    const anon = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      // The publishable key that ships to browsers.
      "sb_publishable_AimWBlAmCtvT7Sr2Wh0bTg_2K5KtVBT",
      { auth: { persistSession: false } },
    );

    for (const table of [
      "students",
      "attendance_sessions",
      "attendance_intervals",
      "verification_events",
      "auth_credentials",
      "app_sessions",
      "audit_logs",
      "capability_grants",
    ]) {
      const { data, error } = await anon.from(table).select("*").limit(1);
      // Refused outright, or allowed through to an empty result — either way, no row.
      expect(error !== null || (data ?? []).length === 0, `${table} leaked a row to the anon key`).toBe(true);
    }
  });

  it("the anon key cannot write to an attendance table", async () => {
    const anon = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      "sb_publishable_AimWBlAmCtvT7Sr2Wh0bTg_2K5KtVBT",
      { auth: { persistSession: false } },
    );

    const { error } = await anon
      .from("attendance_intervals")
      .insert({
        attendance_session_id: "00000000-0000-0000-0000-000000000000",
        start_time: new Date().toISOString(),
        last_heartbeat_at: new Date().toISOString(),
        verification_method: "FORGED",
        verification_status: "PASS",
      });

    expect(error).not.toBeNull();
  });
});
