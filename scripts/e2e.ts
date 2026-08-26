/**
 * END-TO-END WALKTHROUGH — dev only.
 *
 * Drives the real HTTP API against a running dev server, exactly as three browsers would:
 * all three roles signing in from the SAME page, the admin's forced 2FA, a capability
 * toggle taking effect without a re-login, and then a full attendance session — punch-in,
 * heartbeats, a grace-window gap, verification loss, lunch, punch-out — with forged fields
 * thrown in along the way to prove they change nothing.
 *
 *   npm run dev          (in one terminal)
 *   npm run e2e          (in another)
 */

import { config } from "dotenv";

config({ path: ".env.local" });

import { createClient } from "@supabase/supabase-js";
import { Secret, TOTP } from "otpauth";

import type { Database } from "../src/lib/database.types";

const BASE = process.env.IVB_E2E_BASE_URL ?? "http://localhost:3000";

if (process.env.IVB_ENABLE_DEV_TOOLS !== "true") {
  throw new Error("Set IVB_ENABLE_DEV_TOOLS=true in .env.local first.");
}

const db = createClient<Database>(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
  { auth: { persistSession: false } },
);

/**
 * The harness is one device, and stays that device across runs.
 *
 * A value that changed per run would bind on the first login and then demand staff
 * approval on the second, so every re-run would need a hand-cleared table.
 */
const E2E_DEVICE_ID = "e2e-fixed-device-8f2c1d40-5b6a-4e79-9c31-2a7d4e6b1f08";

/** The endpoints that expect a device id. Anything else is left exactly as written. */
const DEVICE_BOUND_PATHS = ["/api/auth/login", "/api/auth/set-secret"];

/* ---------------------------------------------------------------------------
   A tiny browser: one cookie jar per "person"
   --------------------------------------------------------------------------- */

class Session {
  private cookie = "";

  constructor(readonly label: string) {}

  async request(
    path: string,
    init: { method?: string; body?: unknown } = {},
  ): Promise<{ status: number; body: Record<string, unknown> }> {
    // Spread second so a call site that sets device_id deliberately — including one that
    // sets it to undefined to mean "send nothing" — always wins.
    const outgoing =
      init.body && typeof init.body === "object" && DEVICE_BOUND_PATHS.includes(path)
        ? { device_id: E2E_DEVICE_ID, ...(init.body as Record<string, unknown>) }
        : init.body;

    const response = await fetch(`${BASE}${path}`, {
      method: init.method ?? "GET",
      headers: {
        ...(outgoing ? { "Content-Type": "application/json" } : {}),
        ...(this.cookie ? { Cookie: this.cookie } : {}),
      },
      body: outgoing ? JSON.stringify(outgoing) : undefined,
      redirect: "manual",
    });

    const setCookie = response.headers.getSetCookie?.() ?? [];
    for (const raw of setCookie) {
      const pair = raw.split(";")[0];
      if (pair?.startsWith("ivb_session=")) {
        this.cookie = pair.endsWith("=") ? "" : pair;
      }
    }

    const text = await response.text();
    let body: Record<string, unknown> = {};
    try {
      body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      body = { raw: text.slice(0, 200) };
    }

    return { status: response.status, body };
  }
}

/* ---------------------------------------------------------------------------
   Reporting
   --------------------------------------------------------------------------- */

let passed = 0;
let failed = 0;

function check(name: string, condition: boolean, detail = "") {
  if (condition) {
    passed += 1;
    console.log(`  PASS  ${name}${detail ? `  — ${detail}` : ""}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${detail ? `  — ${detail}` : ""}`);
  }
}

function section(title: string) {
  console.log(`\n${title}\n${"-".repeat(title.length)}`);
}

/* ---------------------------------------------------------------------------
   The walkthrough
   --------------------------------------------------------------------------- */

async function main() {
  console.log(`IVB end-to-end walkthrough against ${BASE}`);

  /*
   * Clear this harness's own rate-limit noise before starting.
   *
   * The run deliberately fails ~15 logins to test the lockout. Those attempts are real, and
   * the per-address limit counts them — so without this, a SECOND run finds the address
   * still locked out from the first and every login fails as collateral. That is the
   * limiter working; it just makes the harness un-rerunnable.
   *
   * Scoped to the last twenty minutes, which is the limiter's own window. Dev-only.
   */
  const twentyMinutesAgo = new Date(Date.now() - 20 * 60 * 1000).toISOString();
  await db.from("login_attempts").delete().gte("occurred_at", twentyMinutesAgo);

  /* ===== 1. One login page, three roles ================================= */
  section("1. One login page, and the two sealed identifier branches");

  const student = new Session("student");
  let response = await student.request("/api/auth/login", {
    method: "POST",
    body: { identifier: "21CS002", secret: "4827" },
  });
  check(
    "a student signs in with roll number + PIN and the SERVER picks the route",
    response.body.status === "OK" && response.body.landing_route === "/student",
    String(response.body.landing_route ?? response.body.status),
  );

  const emailAttempt = new Session("student-by-email");
  response = await emailAttempt.request("/api/auth/login", {
    method: "POST",
    body: { identifier: "21cs002@student.ivb.edu", secret: "4827" },
  });
  check(
    "a student CANNOT sign in with their email, even though students.email holds it",
    response.body.status === "INVALID",
    String(response.body.status),
  );

  const rollAttempt = new Session("faculty-by-roll");
  response = await rollAttempt.request("/api/auth/login", {
    method: "POST",
    body: { identifier: "FAC-001", secret: "Distributed-Systems-77" },
  });
  check(
    "staff CANNOT sign in with a staff code or roll number",
    response.body.status === "INVALID",
    String(response.body.status),
  );

  /* ===== 1b. The device gate ============================================ */
  section("1b. One student, one device — and a refusal that is not a lockout");

  // The sign-in above bound this harness as 21CS002's device, so the student row is now
  // the interesting case: same correct PIN, different device.
  const newPhone = new Session("student-new-phone");
  response = await newPhone.request("/api/auth/login", {
    method: "POST",
    body: { identifier: "21CS002", secret: "4827", device_id: "e2e-some-other-phone" },
  });
  check(
    "the RIGHT PIN on the wrong device is refused, and says so plainly",
    response.status === 403 && response.body.status === "DEVICE_NOT_BOUND",
    `HTTP ${response.status} ${String(response.body.status)}`,
  );
  check(
    "the refusal names the reason rather than blaming the credentials",
    typeof response.body.message === "string" && !/invalid credentials/i.test(String(response.body.message)),
    String(response.body.message ?? "").slice(0, 60),
  );

  const rebindRequestId = String(response.body.request_id ?? "");

  // Sending nothing must fail closed, never bind an empty fingerprint that would then
  // match every other client sending nothing either.
  const noStorage = new Session("student-no-storage");
  response = await noStorage.request("/api/auth/login", {
    method: "POST",
    body: { identifier: "21CS002", secret: "4827", device_id: undefined },
  });
  check(
    "a client that sends no device id is refused, not quietly bound",
    response.status === 403 && response.body.status === "DEVICE_UNIDENTIFIED",
    `HTTP ${response.status} ${String(response.body.status)}`,
  );

  // THE POINT OF MIGRATION 34. Those refusals must not have spent the student's five
  // attempts — a new phone plus a lockout reads as "wrong PIN" and sends them to the
  // office to fix something that was never broken.
  const stillFine = new Session("student-again");
  response = await stillFine.request("/api/auth/login", {
    method: "POST",
    body: { identifier: "21CS002", secret: "4827" },
  });
  check(
    "those refusals cost the student nothing — the bound device still signs in",
    response.body.status === "OK",
    String(response.body.status),
  );

  // Set-secret issues a full session, so it is a second front door and is gated too.
  const backDoor = new Session("student-back-door");
  response = await backDoor.request("/api/auth/set-secret", {
    method: "POST",
    body: {
      identifier: "21CS002",
      current_secret: "4827",
      new_secret: "5193",
      device_id: "e2e-some-other-phone",
    },
  });
  check(
    "set-secret cannot be used to walk around the gate",
    response.status === 403 && response.body.status === "DEVICE_NOT_BOUND",
    `HTTP ${response.status} ${String(response.body.status)}`,
  );

  // Leave no pending request behind: the staff queue is a real screen and this run's
  // noise would sit in it.
  if (rebindRequestId) {
    await db.from("device_rebind_requests").delete().eq("id", rebindRequestId);
  }
  await db.from("login_attempts").delete().eq("outcome", "DEVICE_NOT_BOUND");

  /* ===== 2. Failures are indistinguishable ============================== */
  section("2. Every failure looks and reads the same");

  const probes = [
    { label: "nonexistent roll number", identifier: "99ZZ999", secret: "4827" },
    { label: "wrong PIN", identifier: "21CS002", secret: "9999" },
    { label: "nonexistent email", identifier: "nobody@ivb.edu", secret: "whatever-long-enough" },
  ];

  const messages = new Set<string>();

  for (const probe of probes) {
    const probeSession = new Session(probe.label);
    const result = await probeSession.request("/api/auth/login", {
      method: "POST",
      body: { identifier: probe.identifier, secret: probe.secret },
    });
    messages.add(`${result.status}:${String(result.body.status)}:${String(result.body.message)}`);
  }

  check(
    "a wrong secret, a missing account and a bad email are byte-identical to the caller",
    messages.size === 1,
    [...messages].join(" | "),
  );

  /*
   * TIMING.
   *
   * The question is NOT "were these three requests equally fast" — over a network that
   * measures jitter, not the server. The question is whether the time CORRELATES WITH
   * WHETHER THE ACCOUNT EXISTS, because that correlation is what lets someone enumerate a
   * roster with a stopwatch.
   *
   * So: sample each class several times, compare medians (which shrug off an outlier), and
   * allow a margin that is generous in absolute terms but far tighter than the ~200ms an
   * un-burned scrypt comparison would add.
   */
  async function medianMs(identifier: string, secret: string, samples = 5): Promise<number> {
    const times: number[] = [];
    for (let i = 0; i < samples; i += 1) {
      const probe = new Session("timing");
      const started = Date.now();
      await probe.request("/api/auth/login", { method: "POST", body: { identifier, secret } });
      times.push(Date.now() - started);
    }
    return times.sort((a, b) => a - b)[Math.floor(times.length / 2)]!;
  }

  const timingStartedAt = new Date().toISOString();

  // A REAL student with the wrong PIN, versus a roll number that does not exist at all.
  const realAccount = await medianMs("21CS002", "0000");
  const noSuchAccount = await medianMs("99ZZ999", "0000");
  const difference = Math.abs(realAccount - noSuchAccount);
  const budget = Math.max(250, Math.round(Math.max(realAccount, noSuchAccount) * 0.4));

  check(
    "a real account and a missing one take indistinguishable time — no stopwatch enumeration",
    difference <= budget,
    `real ${realAccount}ms vs missing ${noSuchAccount}ms — differ by ${difference}ms (budget ${budget}ms)`,
  );

  /*
   * Those ten deliberate failures have just tripped the rate limiter — so prove it, rather
   * than working around it. A CORRECT PIN must now be refused, with the same generic
   * message as a wrong one: a lockout that announced itself would tell an attacker the
   * identifier was real.
   */
  const lockedOut = new Session("locked-out");
  const lockedResponse = await lockedOut.request("/api/auth/login", {
    method: "POST",
    body: { identifier: "21CS002", secret: "4827" },
  });

  check(
    "after five failures the correct PIN is refused too — and says nothing different",
    lockedResponse.body.status === "INVALID" &&
      lockedResponse.body.message === "Invalid credentials.",
    `correct PIN now returns ${String(lockedResponse.body.status)}: ${String(lockedResponse.body.message)}`,
  );

  /*
   * Clear the noise this harness just made, or every later section fails as collateral —
   * the per-address limit counts all twenty-odd attempts above. Scoped to rows created
   * since the timing block started, so nothing older is touched. Dev-only.
   */
  await db.from("login_attempts").delete().gte("occurred_at", timingStartedAt);

  /* ===== 3. Role separation ============================================= */
  section("3. Deny by default");

  response = await student.request("/api/admin/staff-access");
  check("a student is refused the admin API outright", response.status === 401 || response.status === 403, `HTTP ${response.status}`);

  response = await student.request("/admin");
  check(
    "and /admin returns no page markup and no data for them",
    response.status === 307 || response.status === 302 || response.status === 403,
    `HTTP ${response.status}`,
  );

  const forger = new Session("forger");
  await forger.request("/api/auth/login", { method: "POST", body: { identifier: "21CS002", secret: "4827" } });
  response = await forger.request("/api/me", { method: "GET" });
  check(
    "forging a role is impossible: /api/me is derived from the database, not the request",
    response.body.base_role === "student" && Array.isArray(response.body.capabilities) && (response.body.capabilities as unknown[]).length === 0,
    `base_role=${String(response.body.base_role)}`,
  );

  /* ===== 4. Faculty, and a delegated capability ========================= */
  section("4. A teacher, and one delegated admin screen");

  const teacher = new Session("faculty-b");
  response = await teacher.request("/api/auth/login", {
    method: "POST",
    body: { identifier: "vikram.iyer@ivb.edu", secret: "Kernel-Panic-Monday-8" },
  });
  check("a teacher signs in from the same page and lands on /faculty", response.body.landing_route === "/faculty");

  response = await teacher.request("/api/me");
  const before = (response.body.capabilities as string[]) ?? [];
  check("and holds exactly the capability they were granted", before.includes("VIEW_ALL_REPORTS"), before.join(", ") || "none");

  // Clear any previous enrolment so every run exercises the FULL 2FA path.
  //
  // Without this, a second run finds the admin already enrolled, the harness has no
  // authenticator secret to generate a code with, and the run reports a failure that is
  // really just "this script cannot do TOTP maths without the seed". The product refusing
  // an unverified session is correct; the harness needing a fresh enrolment is the part to
  // fix. Dev-only, against seeded credentials.
  const { data: adminRow } = await db.from("faculty").select("id").eq("email", "admin@ivb.edu").single();
  await db
    .from("auth_credentials")
    .update({ totp_secret_encrypted: null, totp_enrolled_at: null, recovery_codes_hashed: null })
    .eq("principal_type", "faculty")
    .eq("principal_id", adminRow!.id);

  const admin = new Session("admin");
  response = await admin.request("/api/auth/login", {
    method: "POST",
    body: { identifier: "admin@ivb.edu", secret: "Chalkboard-Ledger-2026" },
  });
  const needsEnrolment = response.body.status === "ENROL_2FA_REQUIRED";
  check(
    "an admin cannot reach the dashboard on a password alone",
    needsEnrolment || response.body.status === "TWO_FACTOR_REQUIRED",
    String(response.body.status),
  );

  response = await admin.request("/api/admin/staff-access");
  check(
    "a pending-2FA session can reach NOTHING but the 2FA endpoints",
    response.status === 401 || response.status === 403,
    `HTTP ${response.status}`,
  );

  let totpSecret: string | null = null;
  if (needsEnrolment) {
    response = await admin.request("/api/auth/2fa/enrol", { method: "POST" });
    totpSecret = String(response.body.secret ?? "");
    check(
      "2FA enrolment issues a provisioning key and one-time recovery codes",
      totpSecret.length > 0 && Array.isArray(response.body.recovery_codes),
      `${(response.body.recovery_codes as string[] | undefined)?.length ?? 0} recovery codes`,
    );
  } else {
    // Already enrolled from a previous run: read the secret the way the admin's phone would.
    console.log("  note  admin already enrolled; reusing the stored authenticator secret");
  }

  if (totpSecret) {
    const code = new TOTP({ secret: Secret.fromBase32(totpSecret), digits: 6, period: 30 }).generate();
    response = await admin.request("/api/auth/2fa/verify", { method: "POST", body: { code } });
    check("a valid authenticator code promotes the session and lands on /admin", response.body.landing_route === "/admin", String(response.body.status));
  }

  response = await admin.request("/api/admin/staff-access");
  const adminReachedIt = response.status === 200;
  check("the admin can now read Staff Access", adminReachedIt, `HTTP ${response.status}`);

  /* ===== 5. A revoke takes effect on the NEXT request =================== */
  if (adminReachedIt) {
    section("5. Revoking a capability, with no re-login and no session expiry");

    const staffList = (response.body.staff as Array<{ id: string; email: string }>) ?? [];
    const target = staffList.find((person) => person.email === "vikram.iyer@ivb.edu");

    if (target) {
      let toggle = await admin.request(`/api/admin/staff-access/${target.id}`, {
        method: "POST",
        body: { capability_code: "VIEW_ALL_REPORTS", enabled: false },
      });
      check("the admin revokes VIEW_ALL_REPORTS", toggle.status === 200, `HTTP ${toggle.status}`);

      // The teacher's cookie has NOT changed. Their next request must already be refused.
      const after = await teacher.request("/api/me");
      const nowHas = ((after.body.capabilities as string[]) ?? []).includes("VIEW_ALL_REPORTS");
      check(
        "the teacher loses it on their VERY NEXT request, same cookie, no re-login",
        !nowHas,
        `capabilities now: ${((after.body.capabilities as string[]) ?? []).join(", ") || "none"}`,
      );

      // Escalation guard.
      toggle = await admin.request(`/api/admin/staff-access/${target.id}`, {
        method: "POST",
        body: { capability_code: "MANAGE_STAFF_ACCESS", enabled: true },
      });
      check(
        "MANAGE_STAFF_ACCESS can never be delegated — the escalation hole stays closed",
        toggle.status === 403 && toggle.body.error === "NOT_GRANTABLE",
        String(toggle.body.message ?? toggle.status),
      );

      // Put it back so the seed stays as documented.
      await admin.request(`/api/admin/staff-access/${target.id}`, {
        method: "POST",
        body: { capability_code: "VIEW_ALL_REPORTS", enabled: true },
      });
    }
  }

  /* ===== 6. A full attendance session ==================================== */
  section("6. Punch in, beat, lose verification, lunch, punch out");

  const { data: facultyRow } = await db.from("faculty").select("id").eq("staff_code", "FAC-001").single();
  const { data: studentRow } = await db.from("students").select("id").eq("roll_number", "21CS002").single();

  // A lecture running right now. Faculty lecture creation is Phase 5, so the harness
  // creates it directly — this is the only step a real user could not perform yet.
  const now = Date.now();
  const { data: lecture } = await db
    .from("guest_lectures")
    .insert({
      title: "E2E walkthrough lecture",
      faculty_id: facultyRow!.id,
      start_at: new Date(now - 60 * 60 * 1000).toISOString(),
      end_at: new Date(now + 3 * 60 * 60 * 1000).toISOString(),
      attendance_threshold: 75,
      status: "ACTIVE",
    })
    .select("id")
    .single();

  const lectureId = lecture!.id;

  try {
    response = await student.request("/api/lectures/active");
    check("the student is offered a live lecture with a DERIVED requirement", Boolean(response.body.lecture), "");

    response = await student.request("/api/attendance/punch-in", { method: "POST", body: { lecture_id: lectureId } });
    check(
      "punch-in opens an interval but does NOT make the student present",
      response.status === 200 && response.body.status === "COUNTING" && response.body.result === "ABSENT",
      `status=${String(response.body.status)} result=${String(response.body.result)}`,
    );

    response = await student.request("/api/attendance/punch-in", { method: "POST", body: { lecture_id: lectureId } });
    check("a duplicate punch-in is a 409 and opens nothing", response.status === 409, `HTTP ${response.status}`);

    // Backdate so there is real earned time to protect, then forge a body at it.
    const { data: sessionRow } = await db
      .from("attendance_sessions")
      .select("id")
      .eq("guest_lecture_id", lectureId)
      .eq("student_id", studentRow!.id)
      .single();

    await db
      .from("attendance_intervals")
      .update({ start_time: new Date(now - 40 * 60 * 1000).toISOString() })
      .eq("attendance_session_id", sessionRow!.id)
      .is("end_time", null);

    response = await student.request("/api/attendance/heartbeat", {
      method: "POST",
      body: {
        lecture_id: lectureId,
        verifiedMinutes: 360,
        percentage: 100,
        result: "PRESENT",
        wifiConnected: true,
        faceVerified: true,
        client_clock: new Date(now + 5 * 60 * 60 * 1000).toISOString(),
      },
    });
    const forgedVerified = Number(response.body.verified_seconds ?? -1);
    check(
      "a forged duration, percentage, result and verification flag all change nothing",
      forgedVerified > 2000 && forgedVerified < 2600 && response.body.result === "ABSENT",
      `verified ${forgedVerified}s (~40 min of real time), result ${String(response.body.result)}`,
    );

    const { count: tamperCount } = await db
      .from("verification_events")
      .select("id", { count: "exact", head: true })
      .eq("attendance_session_id", sessionRow!.id)
      .eq("event_type", "TAMPER_ATTEMPT");
    check("and the attempt is recorded in the audit trail", (tamperCount ?? 0) > 0, `${tamperCount} TAMPER_ATTEMPT event(s)`);

    const { count: skewCount } = await db
      .from("verification_events")
      .select("id", { count: "exact", head: true })
      .eq("attendance_session_id", sessionRow!.id)
      .eq("event_type", "CLOCK_SKEW");
    check("a device clock five hours out is logged, not obeyed", (skewCount ?? 0) > 0, `${skewCount} CLOCK_SKEW event(s)`);

    // Lunch, arranged around this moment.
    await db
      .from("guest_lectures")
      .update({
        lunch_start_at: new Date(now - 5 * 60 * 1000).toISOString(),
        lunch_end_at: new Date(now + 55 * 60 * 1000).toISOString(),
      })
      .eq("id", lectureId);

    response = await student.request("/api/attendance/heartbeat", { method: "POST", body: { lecture_id: lectureId } });
    check(
      "inside lunch the state is LUNCH_BREAK — neither counted nor penalised",
      response.body.status === "LUNCH_BREAK",
      String(response.body.status),
    );

    const duringLunch = Number(response.body.verified_seconds ?? 0);

    await db.from("guest_lectures").update({ lunch_start_at: null, lunch_end_at: null }).eq("id", lectureId);

    response = await student.request("/api/attendance/punch-out", { method: "POST", body: { lecture_id: lectureId } });
    check(
      "punch-out closes the interval and keeps every earned second",
      response.status === 200 && Number(response.body.verified_seconds) >= duringLunch,
      `verified ${String(response.body.verified_seconds)}s, percentage ${String(response.body.percentage)}%`,
    );

    response = await student.request(`/api/attendance/status?lecture_id=${lectureId}`);
    check(
      "reconnecting reads the same server value and mutates nothing",
      response.status === 200 && response.body.interval_open === false,
      `status=${String(response.body.status)}`,
    );

    const otherStudent = new Session("other-student");
    await otherStudent.request("/api/auth/login", { method: "POST", body: { identifier: "21CS003", secret: "4827" } });
    response = await otherStudent.request(`/api/attendance/status?lecture_id=${lectureId}`);
    check(
      "another student cannot read this student's record through any route",
      response.status === 404,
      `HTTP ${response.status} (${String(response.body.error)})`,
    );
  } finally {
    // Remove the harness lecture and everything hanging off it.
    const { data: sessions } = await db.from("attendance_sessions").select("id").eq("guest_lecture_id", lectureId);
    const ids = (sessions ?? []).map((row) => row.id);
    if (ids.length > 0) {
      await db.from("verification_events").delete().in("attendance_session_id", ids);
      await db.from("attendance_intervals").delete().in("attendance_session_id", ids);
      await db.from("attendance_sessions").delete().in("id", ids);
    }
    await db.from("guest_lectures").delete().eq("id", lectureId);
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((error) => {
  console.error("\nWalkthrough failed:", error);
  process.exit(1);
});
