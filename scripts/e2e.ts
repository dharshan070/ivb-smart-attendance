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

/**
 * The student this harness signs in as — and why it is NOT 21CS002.
 *
 * 21CS002 is the account a human uses to demonstrate the product. Device binding allows one
 * active device per student and an approval REVOKES the previous one, so the harness and
 * the person were quietly taking the account off each other. The person won, correctly, and
 * the suite then crashed on an attendance session that was never created.
 *
 * 21CS019 is reserved for the harness. Do not demonstrate with it, and do not move these
 * tests back onto a documented demo account: this database is shared with production.
 */
const E2E_STUDENT = "21CS019";

/** The endpoints that expect a device id. Anything else is left exactly as written. */
const DEVICE_BOUND_PATHS = ["/api/auth/login", "/api/auth/set-secret"];

/* ---------------------------------------------------------------------------
   A tiny browser: one cookie jar per "person"
   --------------------------------------------------------------------------- */

class Session {
  // A jar, not a single cookie. Sign-in now sets two: the session, and the httpOnly note
  // that /login/device reads. Keeping only one of them made this harness stop behaving
  // like the browser it is standing in for.
  private jar = new Map<string, string>();

  constructor(readonly label: string) {}

  /** What a server-side check would see. Used to assert a cookie was set at all. */
  cookieNames(): string[] {
    return [...this.jar.keys()].sort();
  }

  setCookie(name: string, value: string): void {
    this.jar.set(name, value);
  }

  /** Pretend to be a particular browser, for the phone-only check. */
  private userAgent: string | null = null;

  as(userAgent: string): this {
    this.userAgent = userAgent;
    return this;
  }

  async request(
    path: string,
    init: { method?: string; body?: unknown } = {},
  ): Promise<{ status: number; body: Record<string, unknown>; text: string }> {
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
        ...(this.jar.size
          ? { Cookie: [...this.jar].map(([name, value]) => `${name}=${value}`).join("; ") }
          : {}),
        ...(this.userAgent ? { "User-Agent": this.userAgent } : {}),
      },
      body: outgoing ? JSON.stringify(outgoing) : undefined,
      redirect: "manual",
    });

    for (const raw of response.headers.getSetCookie?.() ?? []) {
      const pair = raw.split(";")[0] ?? "";
      const eq = pair.indexOf("=");
      if (eq <= 0) continue;

      const name = pair.slice(0, eq);
      const value = pair.slice(eq + 1);
      // An empty value is how a server deletes a cookie; mirror that rather than storing
      // an empty string the next request would then send back.
      if (value === "") this.jar.delete(name);
      else this.jar.set(name, value);
    }

    const text = await response.text();
    let body: Record<string, unknown> = {};
    try {
      body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      body = { raw: text.slice(0, 200) };
    }

    return { status: response.status, body, text };
  }
}

/* ---------------------------------------------------------------------------
   The admin's authenticator is BORROWED, never destroyed
   ---------------------------------------------------------------------------

   This harness has to enrol 2FA from scratch, because it cannot generate codes for a
   secret it has never seen. It used to do that by wiping the admin's secret, enrolment
   timestamp and all ten recovery codes — permanently. Anyone who had paired a real
   authenticator with admin@ivb.edu found every code rejected as INVALID from the next
   e2e run onwards, with nothing in the product to explain why.

   So: snapshot first, restore afterwards, including when the run fails partway.

   The deeper problem is that this database is the one production points at. Until there is
   a separate dev project, a test run and a real sign-in share one set of credentials, and
   a restore is the most this script can honestly offer.
   --------------------------------------------------------------------------- */

interface Admin2faSnapshot {
  principalId: string;
  totp_secret_encrypted: string | null;
  totp_enrolled_at: string | null;
  recovery_codes_hashed: string[] | null;
}

let borrowedAdmin2fa: Admin2faSnapshot | null = null;

async function restoreAdmin2fa(): Promise<void> {
  if (!borrowedAdmin2fa) return;

  const snapshot = borrowedAdmin2fa;
  borrowedAdmin2fa = null;

  await db
    .from("auth_credentials")
    .update({
      totp_secret_encrypted: snapshot.totp_secret_encrypted,
      totp_enrolled_at: snapshot.totp_enrolled_at,
      recovery_codes_hashed: snapshot.recovery_codes_hashed,
    })
    .eq("principal_type", "faculty")
    .eq("principal_id", snapshot.principalId);

  console.log(
    snapshot.totp_secret_encrypted
      ? "  note  admin@ivb.edu's own 2FA enrolment restored"
      : "  note  admin@ivb.edu had no enrolment before this run; left unenrolled",
  );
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

  // Start from an unbound harness student, so a previous run — or anyone who happened to
  // sign in as it — cannot leave this one refused at the door. Only ever touches the
  // reserved account named above.
  const { data: harnessStudent } = await db
    .from("students")
    .select("id")
    .eq("roll_number", E2E_STUDENT)
    .maybeSingle();

  if (harnessStudent) {
    await db.from("device_rebind_requests").delete().eq("student_id", harnessStudent.id);
    await db.from("student_devices").delete().eq("student_id", harnessStudent.id);
  }

  /* ===== 1. One login page, three roles ================================= */
  section("1. One login page, and the two sealed identifier branches");

  const student = new Session("student");
  let response = await student.request("/api/auth/login", {
    method: "POST",
    body: { identifier: "21CS019", secret: "4827" },
  });
  check(
    "a student signs in with roll number + PIN and the SERVER picks the route",
    response.body.status === "OK" && response.body.landing_route === "/student",
    String(response.body.landing_route ?? response.body.status),
  );

  const emailAttempt = new Session("student-by-email");
  response = await emailAttempt.request("/api/auth/login", {
    method: "POST",
    body: { identifier: "21cs019@student.ivb.edu", secret: "4827" },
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

  // The sign-in above bound this harness as 21CS019's device, so the student row is now
  // the interesting case: same correct PIN, different device.
  const newPhone = new Session("student-new-phone");
  response = await newPhone.request("/api/auth/login", {
    method: "POST",
    body: { identifier: "21CS019", secret: "4827", device_id: "e2e-some-other-phone" },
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

  check(
    "and it hands back NO request id, fingerprint or policy — only a status and a sentence",
    Object.keys(response.body).sort().join(",") === "message,status",
    Object.keys(response.body).sort().join(","),
  );
  check(
    "the refusal leaves an httpOnly note for the device screen to read",
    newPhone.cookieNames().includes("ivb_device_notice"),
    newPhone.cookieNames().join(", ") || "no cookies",
  );

  // ---- the screen itself -------------------------------------------------
  response = await newPhone.request("/api/auth/device-status");
  const pending = (response.body.request ?? {}) as Record<string, unknown>;
  check(
    "the device screen can read its own pending request without a session",
    response.status === 200 && response.body.state === "NOT_BOUND" && pending.status === "PENDING",
    `${String(response.body.state)} / ${String(pending.status)}`,
  );
  check(
    "and that status leaks no fingerprint, user agent, student id or policy",
    Object.keys(pending).sort().join(",") === "decided_at,kind,requested_at,status" &&
      !/fingerprint|user_agent|student_id|policy/i.test(response.text),
    Object.keys(pending).sort().join(","),
  );

  response = await newPhone.request("/login/device");
  check(
    "/login/device renders for a student with no session at all",
    response.status === 200 && /not recognised/i.test(response.text),
    `HTTP ${response.status}`,
  );
  check(
    "the page tells them their PIN was fine and staff are the next step",
    /correct/i.test(response.text) &&
      /staff/i.test(response.text) &&
      !/invalid credentials/i.test(response.text),
    "explains the block without blaming the credentials",
  );
  // Read the real row and assert its secrets by VALUE. Scanning for "something that looks
  // like a hash" would trip over Next.js's own chunk hashes and prove nothing.
  const { data: raised } = await db
    .from("device_rebind_requests")
    .select("id, device_fingerprint_hash, requested_user_agent")
    .eq("status", "PENDING")
    .order("requested_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  const pageMarkup = response.text;
  check(
    "and prints none of it: not the fingerprint, not the request id, not the roll number",
    Boolean(raised) &&
      !pageMarkup.includes(raised!.device_fingerprint_hash) &&
      !pageMarkup.includes(raised!.id) &&
      !pageMarkup.includes("21CS019"),
    raised ? "checked against the real pending row" : "NO PENDING ROW FOUND",
  );

  // A note the student edited is not a note. It must degrade to "nothing pending", which
  // is exactly what someone who never signed in sees.
  const noteForger = new Session("device-note-forger");
  noteForger.setCookie("ivb_device_notice", "request:' or 1=1 --");
  response = await noteForger.request("/api/auth/device-status");
  check(
    "a forged device note is refused and reveals nothing",
    response.status === 200 && response.body.state === "NONE",
    String(response.body.state),
  );

  const stranger = new Session("device-no-note");
  response = await stranger.request("/api/auth/device-status");
  check(
    "and a browser that was never refused is told the same thing",
    response.status === 200 && response.body.state === "NONE",
    String(response.body.state),
  );

  // Sending nothing must fail closed, never bind an empty fingerprint that would then
  // match every other client sending nothing either.
  const noStorage = new Session("student-no-storage");
  response = await noStorage.request("/api/auth/login", {
    method: "POST",
    body: { identifier: "21CS019", secret: "4827", device_id: undefined },
  });
  check(
    "a client that sends no device id is refused, not quietly bound",
    response.status === 403 && response.body.status === "DEVICE_UNIDENTIFIED",
    `HTTP ${response.status} ${String(response.body.status)}`,
  );

  response = await noStorage.request("/api/auth/device-status");
  check(
    "  ...and is told it is a BROWSER problem, not a pending approval",
    response.body.state === "UNIDENTIFIED" && response.body.request === undefined,
    String(response.body.state),
  );

  response = await noStorage.request("/login/device");
  check(
    "  ...and its screen asks them to allow site data, not to find a staff member",
    response.status === 200 &&
      /cannot identify this browser/i.test(response.text) &&
      /site data|incognito|private/i.test(response.text),
    `HTTP ${response.status}`,
  );

  // THE POINT OF MIGRATION 34. Those refusals must not have spent the student's five
  // attempts — a new phone plus a lockout reads as "wrong PIN" and sends them to the
  // office to fix something that was never broken.
  const stillFine = new Session("student-again");
  response = await stillFine.request("/api/auth/login", {
    method: "POST",
    body: { identifier: "21CS019", secret: "4827" },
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
      identifier: "21CS019",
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

  // ---- and what the student sees once staff say yes ---------------------
  // On its own student, so approving a device here cannot disturb 21CS019's binding and
  // the checks above that depend on it.
  const { data: spare } = await db
    .from("students")
    .select("id")
    .eq("roll_number", "21CS004")
    .maybeSingle();

  if (spare) {
    await db.from("device_rebind_requests").delete().eq("student_id", spare.id);
    await db.from("student_devices").delete().eq("student_id", spare.id);

    // Bind one device, then arrive on another — the ordinary "I got a new phone" story.
    const firstPhone = new Session("spare-first-phone");
    await firstPhone.request("/api/auth/login", {
      method: "POST",
      body: { identifier: "21CS004", secret: "4827" },
    });

    const secondPhone = new Session("spare-second-phone");
    response = await secondPhone.request("/api/auth/login", {
      method: "POST",
      body: { identifier: "21CS004", secret: "4827", device_id: "e2e-spare-second-phone" },
    });
    check(
      "a second device raises a request the student can watch",
      response.status === 403 && response.body.status === "DEVICE_NOT_BOUND",
      `HTTP ${response.status} ${String(response.body.status)}`,
    );

    const { data: admin } = await db
      .from("faculty")
      .select("id")
      .eq("email", "admin@ivb.edu")
      .maybeSingle();

    const { data: waiting } = await db
      .from("device_rebind_requests")
      .select("id")
      .eq("student_id", spare.id)
      .eq("status", "PENDING")
      .maybeSingle();

    if (admin && waiting) {
      await db.rpc("ivb_decide_rebind" as never, {
        p_actor_id: admin.id,
        p_request_id: waiting.id,
        p_approve: true,
        p_note: "e2e: approving so the student-facing screen can be checked",
      } as never);
    }

    response = await secondPhone.request("/api/auth/device-status");
    check(
      "once staff approve, the screen the student is sitting on says so",
      response.body.state === "NOT_BOUND" &&
        ((response.body.request ?? {}) as Record<string, unknown>).status === "APPROVED",
      String(((response.body.request ?? {}) as Record<string, unknown>).status),
    );

    response = await secondPhone.request("/login/device");
    check(
      "  ...and the heading agrees with it — no 'not recognised' above 'approved'",
      response.status === 200 &&
        /device is approved/i.test(response.text) &&
        !/is not recognised/i.test(response.text),
      `HTTP ${response.status}`,
    );

    response = await secondPhone.request("/api/auth/login", {
      method: "POST",
      body: { identifier: "21CS004", secret: "4827", device_id: "e2e-spare-second-phone" },
    });
    check(
      "  ...and the approval is real: the new device signs in",
      response.body.status === "OK",
      String(response.body.status),
    );

    await db.from("device_rebind_requests").delete().eq("student_id", spare.id);
    await db.from("student_devices").delete().eq("student_id", spare.id);
  }

  // Leave no pending request behind: the staff queue is a real screen and this run's
  // noise would sit in it.
  const { data: subject } = await db
    .from("students")
    .select("id")
    .eq("roll_number", "21CS019")
    .maybeSingle();

  if (subject) {
    await db.from("device_rebind_requests").delete().eq("student_id", subject.id);
  }
  await db.from("login_attempts").delete().eq("outcome", "DEVICE_NOT_BOUND");

  /* ===== 2. Failures are indistinguishable ============================== */
  section("2. Every failure looks and reads the same");

  const probes = [
    { label: "nonexistent roll number", identifier: "99ZZ999", secret: "4827" },
    { label: "wrong PIN", identifier: "21CS019", secret: "9999" },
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
  const realAccount = await medianMs("21CS019", "0000");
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
    body: { identifier: "21CS019", secret: "4827" },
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
  await forger.request("/api/auth/login", { method: "POST", body: { identifier: "21CS019", secret: "4827" } });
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

  // Borrow the admin's 2FA for the length of this run, then hand it back. See the note
  // above restoreAdmin2fa — this used to be a permanent wipe, and it is exactly what turns
  // a working authenticator into "that code is not valid".
  const { data: adminRow } = await db.from("faculty").select("id").eq("email", "admin@ivb.edu").single();

  const { data: adminCredential } = await db
    .from("auth_credentials")
    .select("totp_secret_encrypted, totp_enrolled_at, recovery_codes_hashed")
    .eq("principal_type", "faculty")
    .eq("principal_id", adminRow!.id)
    .maybeSingle();

  borrowedAdmin2fa = {
    principalId: adminRow!.id,
    totp_secret_encrypted: adminCredential?.totp_secret_encrypted ?? null,
    totp_enrolled_at: adminCredential?.totp_enrolled_at ?? null,
    recovery_codes_hashed: adminCredential?.recovery_codes_hashed ?? null,
  };

  if (adminCredential?.totp_secret_encrypted) {
    console.log("  note  borrowing admin@ivb.edu's 2FA enrolment; it is restored at the end");
  }

  await db
    .from("auth_credentials")
    .update({ totp_secret_encrypted: null, totp_enrolled_at: null, recovery_codes_hashed: null })
    .eq("principal_type", "faculty")
    .eq("principal_id", adminRow!.id);

  let admin = new Session("admin");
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

  for (const guarded of ["/api/admin/students", "/api/admin/staff", "/api/faculty/lectures"]) {
    response = await admin.request(guarded);
    check(
      `  ...including ${guarded}`,
      response.status === 401 || response.status === 403,
      `HTTP ${response.status}`,
    );
  }

  response = await admin.request("/admin");
  check(
    "  ...and /admin itself serves no markup to a half-authenticated session",
    (response.status === 302 || response.status === 307) && !/staff access/i.test(response.text),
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

  // ---- reloading the enrolment screen must not move the goalposts ----------
  //
  // THE BUG THIS GUARDS. /api/auth/2fa/enrol is called every time the enrolment screen
  // loads, and it used to mint a new secret each time. Scan the QR, refresh the page, and
  // the server had silently replaced the secret behind the code your phone was generating.
  // Every correct code was then rejected as "That code is not valid", with the real cause
  // invisible from either end.
  if (needsEnrolment && totpSecret) {
    const again = await admin.request("/api/auth/2fa/enrol", { method: "POST" });
    const secondSecret = String(again.body.secret ?? "");

    check(
      "reloading the enrolment screen resumes it — the QR already scanned still works",
      secondSecret === totpSecret,
      secondSecret === totpSecret ? "same secret returned" : "SECRET CHANGED between calls",
    );

    const stillGood = new TOTP({ secret: Secret.fromBase32(totpSecret), digits: 6, period: 30 }).generate();
    const proof = await admin.request("/api/auth/2fa/verify", { method: "POST", body: { code: stillGood } });
    check(
      "  ...and a code from the FIRST QR is accepted after that reload",
      proof.body.status === "OK" || proof.body.landing_route === "/admin",
      String(proof.body.status),
    );

    // That verify promoted the session, so re-open a pending one for the checks below.
    const fresh = new Session("admin");
    await fresh.request("/api/auth/login", {
      method: "POST",
      body: { identifier: "admin@ivb.edu", secret: "Chalkboard-Ledger-2026" },
    });
    admin = fresh;
  }

  if (totpSecret) {
    const authenticator = new TOTP({ secret: Secret.fromBase32(totpSecret), digits: 6, period: 30 });

    // ---- a wrong code, before the right one ------------------------------
    const real = authenticator.generate();
    const wrong = String((Number(real) + 1) % 1_000_000).padStart(6, "0");

    response = await admin.request("/api/auth/2fa/verify", { method: "POST", body: { code: wrong } });
    check(
      "a wrong authenticator code is refused",
      response.status === 401 && response.body.status === "INVALID",
      `HTTP ${response.status} ${String(response.body.status)}`,
    );

    response = await admin.request("/api/admin/staff-access");
    check(
      "  ...and refusing it promotes nothing — the session is still shut out",
      response.status === 401 || response.status === 403,
      `HTTP ${response.status}`,
    );

    // A code from ten periods ago is one an attacker read over a shoulder five minutes ago.
    const stale = authenticator.generate({ timestamp: Date.now() - 5 * 60 * 1000 });
    response = await admin.request("/api/auth/2fa/verify", { method: "POST", body: { code: stale } });
    check(
      "an expired code is refused, however real it once was",
      response.status === 401 && response.body.status === "INVALID",
      `HTTP ${response.status} ${String(response.body.status)}`,
    );

    // ---- the right one ---------------------------------------------------
    const code = authenticator.generate();
    response = await admin.request("/api/auth/2fa/verify", { method: "POST", body: { code } });
    check("a valid authenticator code promotes the session and lands on /admin", response.body.landing_route === "/admin", String(response.body.status));
    check(
      "  ...and the response carries no secret, no recovery code and no OTP",
      !/secret|recovery|provisioning|otpauth/i.test(response.text),
      Object.keys(response.body).sort().join(","),
    );
  }

  response = await admin.request("/api/admin/staff-access");
  const adminReachedIt = response.status === 200;
  check("the admin can now read Staff Access", adminReachedIt, `HTTP ${response.status}`);

  // ---- signing out and back in must ask again ---------------------------
  // On a SEPARATE session, so the one section 5 is about to use stays authenticated.
  const relogin = new Session("admin-relogin");
  await relogin.request("/api/auth/login", {
    method: "POST",
    body: { identifier: "admin@ivb.edu", secret: "Chalkboard-Ledger-2026" },
  });
  await relogin.request("/api/auth/logout", { method: "POST" });

  response = await relogin.request("/api/auth/login", {
    method: "POST",
    body: { identifier: "admin@ivb.edu", secret: "Chalkboard-Ledger-2026" },
  });
  check(
    "after signing out, the password alone still does not open the account",
    response.body.status === "TWO_FACTOR_REQUIRED",
    String(response.body.status),
  );

  response = await relogin.request("/api/admin/staff-access");
  check(
    "  ...and that fresh pending session reaches nothing either",
    response.status === 401 || response.status === 403,
    `HTTP ${response.status}`,
  );

  // Enrolment cannot be restarted to get a secret the attacker chooses.
  response = await relogin.request("/api/auth/2fa/enrol", { method: "POST" });
  check(
    "  ...and re-enrolment is refused for an account that is already enrolled",
    response.status === 409 && !/secret|otpauth/i.test(response.text),
    `HTTP ${response.status} ${String(response.body.error)}`,
  );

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

  /* ===== 5b. The staff device-change queue =============================== */
  if (adminReachedIt) {
    section("5b. The device change queue, and who is allowed to work it");

    // A student nothing else in this run touches, so approving here disturbs nothing.
    const { data: queueStudent } = await db
      .from("students")
      .select("id")
      .eq("roll_number", "21CS005")
      .maybeSingle();

    if (queueStudent) {
      await db.from("device_rebind_requests").delete().eq("student_id", queueStudent.id);
      await db.from("student_devices").delete().eq("student_id", queueStudent.id);

      // Bind one device, then arrive on another.
      const oldPhone = new Session("queue-old-phone");
      await oldPhone.request("/api/auth/login", {
        method: "POST",
        body: { identifier: "21CS005", secret: "4827" },
      });

      const newPhone = new Session("queue-new-phone");
      await newPhone.request("/api/auth/login", {
        method: "POST",
        body: { identifier: "21CS005", secret: "4827", device_id: "e2e-queue-new-phone" },
      });

      // ---- who may work the queue ---------------------------------------
      let queue = await teacher.request("/api/admin/device-requests");
      check(
        "a teacher WITHOUT Approve device changes cannot see the queue",
        queue.status === 403,
        `HTTP ${queue.status}`,
      );

      queue = await admin.request("/api/admin/device-requests");
      const listed = (queue.body.requests as Array<Record<string, unknown>>) ?? [];
      const mine = listed.find((row) => row.roll_number === "21CS005");
      check(
        "the admin sees the request waiting, with the student named",
        queue.status === 200 && Boolean(mine) && mine!.status === "PENDING",
        `${listed.length} in the queue`,
      );
      check(
        "  ...and the queue never hands out the device fingerprint",
        !/fingerprint/i.test(queue.text) &&
          Object.keys(mine ?? {}).sort().join(",") ===
            "class_name,decided_at,decided_by,decision_note,full_name,id,kind,previous_devices,reason,requested_at,roll_number,status,student_id,user_agent",
        Object.keys(mine ?? {}).length + " fields",
      );

      // ---- delegation actually works ------------------------------------
      const { data: teacherRow } = await db
        .from("faculty")
        .select("id")
        .eq("email", "vikram.iyer@ivb.edu")
        .maybeSingle();

      if (teacherRow) {
        await admin.request(`/api/admin/staff-access/${teacherRow.id}`, {
          method: "POST",
          body: { capability_code: "APPROVE_DEVICE_REBIND", enabled: true },
        });

        queue = await teacher.request("/api/admin/device-requests");
        check(
          "  ...and granting it lets that same teacher in, on their very next request",
          queue.status === 200,
          `HTTP ${queue.status}`,
        );

        await admin.request(`/api/admin/staff-access/${teacherRow.id}`, {
          method: "POST",
          body: { capability_code: "APPROVE_DEVICE_REBIND", enabled: false },
        });

        queue = await teacher.request("/api/admin/device-requests");
        check(
          "  ...and revoking it shuts them out again, same cookie",
          queue.status === 403,
          `HTTP ${queue.status}`,
        );
      }

      // ---- the screen itself, while the queue still has work in it ---------
      let screen = await admin.request("/admin/devices");
      check(
        "/admin/devices renders the waiting request, not an empty state",
        screen.status === 200 && /device changes/i.test(screen.text) && /21CS005/.test(screen.text),
        `HTTP ${screen.status}`,
      );
      check(
        "  ...and tells the staff member the check is the person, not the page",
        /person in front of you/i.test(screen.text),
        "the impersonation warning is on the card",
      );
      check(
        "  ...while printing no fingerprint",
        !/[0-9a-f]{64}/.test(screen.text),
        "no keyed hash in the markup",
      );

      screen = await teacher.request("/admin/devices");
      check(
        "  ...and a teacher without the capability gets no markup at all",
        screen.status === 307 || screen.status === 302,
        `HTTP ${screen.status}`,
      );

      // ---- the decision ---------------------------------------------------
      const requestId = String(mine?.id ?? "");
      let decision = await admin.request(`/api/admin/device-requests/${requestId}`, {
        method: "POST",
        body: { approve: true, note: "e2e: student identified at the desk" },
      });
      check(
        "approving binds the new device and ends the student's live sessions",
        decision.status === 200 && decision.body.approved === true,
        `HTTP ${decision.status}, ${String(decision.body.sessions_revoked)} session(s) ended`,
      );

      decision = await admin.request(`/api/admin/device-requests/${requestId}`, {
        method: "POST",
        body: { approve: false },
      });
      check(
        "a decided request is never edited — deciding it twice is refused",
        decision.status === 409 && decision.body.error === "ALREADY_DECIDED",
        `HTTP ${decision.status} ${String(decision.body.error)}`,
      );

      // ---- and it was real -------------------------------------------------
      const afterApproval = new Session("queue-new-phone-again");
      const signIn = await afterApproval.request("/api/auth/login", {
        method: "POST",
        body: { identifier: "21CS005", secret: "4827", device_id: "e2e-queue-new-phone" },
      });
      check(
        "the approved device signs in; the retired one does not",
        signIn.body.status === "OK",
        String(signIn.body.status),
      );

      const oldAgain = new Session("queue-old-phone-again");
      const refused = await oldAgain.request("/api/auth/login", {
        method: "POST",
        body: { identifier: "21CS005", secret: "4827" },
      });
      check(
        "  ...and the device it moved off now has to ask in turn",
        refused.status === 403 && refused.body.status === "DEVICE_NOT_BOUND",
        `HTTP ${refused.status} ${String(refused.body.status)}`,
      );

      queue = await admin.request("/api/admin/device-requests?include_decided=1");
      const history = ((queue.body.requests as Array<Record<string, unknown>>) ?? []).find(
        (row) => row.id === requestId,
      );
      check(
        "the history keeps who decided it, when, and the note they left",
        history?.status === "APPROVED" &&
          Boolean(history?.decided_by) &&
          String(history?.decision_note ?? "").includes("identified at the desk"),
        `${String(history?.status)} by ${String(history?.decided_by)}`,
      );

      await db.from("device_rebind_requests").delete().eq("student_id", queueStudent.id);
      await db.from("student_devices").delete().eq("student_id", queueStudent.id);
    }
  }

  /* ===== 5c. Operational settings ======================================== */
  if (adminReachedIt) {
    section("5c. Settings an admin can change without a deploy");

    // Whatever the policy is now, put it back at the end: it drives the device gate for
    // every student, and section 6 signs one in.
    const original = String((await db.rpc("ivb_get_setting" as never, { p_key: "student_relogin_policy" } as never)).data ?? "DEVICE_CHANGE_ONLY");

    try {
      let settings = await teacher.request("/api/admin/settings");
      check(
        "a teacher cannot read the settings, capabilities or not",
        settings.status === 403,
        `HTTP ${settings.status}`,
      );

      settings = await teacher.request("/api/admin/settings", {
        method: "PATCH",
        body: { key: "student_relogin_policy", value: "ANY_RELOGIN" },
      });
      check(
        "  ...and certainly cannot change them",
        settings.status === 403,
        `HTTP ${settings.status}`,
      );

      settings = await admin.request("/api/admin/settings");
      const rows = (settings.body.settings as Array<Record<string, unknown>>) ?? [];
      check(
        "the admin sees both switches, with their labels and descriptions",
        settings.status === 200 &&
          rows.some((row) => row.key === "student_relogin_policy") &&
          rows.some((row) => row.key === "student_mobile_only"),
        rows.map((row) => String(row.key)).join(", "),
      );

      // ---- the live one changes, and takes effect immediately ------------
      let update = await admin.request("/api/admin/settings", {
        method: "PATCH",
        body: { key: "student_relogin_policy", value: "ANY_RELOGIN" },
      });
      check(
        "the re-login policy can be changed without a deploy",
        update.status === 200,
        `HTTP ${update.status}`,
      );

      const applied = String((await db.rpc("ivb_get_setting" as never, { p_key: "student_relogin_policy" } as never)).data ?? "");
      check(
        "  ...and the database is what actually holds it",
        applied === "ANY_RELOGIN",
        applied,
      );

      const { count: auditRows } = await db
        .from("audit_logs")
        .select("id", { count: "exact", head: true })
        .eq("action", "SETTING_CHANGED");
      check(
        "  ...and the change is written to the audit log, not just applied",
        (auditRows ?? 0) > 0,
        `${auditRows ?? 0} SETTING_CHANGED row(s)`,
      );

      // ---- and the guards -------------------------------------------------
      update = await admin.request("/api/admin/settings", {
        method: "PATCH",
        body: { key: "student_relogin_policy", value: "WHATEVER_I_LIKE" },
      });
      check(
        "an unknown policy value is refused",
        update.status === 400 && update.body.error === "BAD_VALUE",
        `HTTP ${update.status} ${String(update.body.error)}`,
      );

      // Both settings are enforced now, so there is no unimplemented one left to refuse.
      // The rule that an unenforced key must NOT be writable still matters for the next
      // setting somebody adds, so it is pinned in tests/settings-writability.test.ts
      // rather than here. Section 5e exercises this key properly, and puts it back.

      update = await admin.request("/api/admin/settings", {
        method: "PATCH",
        body: { key: "no_such_setting", value: 1 },
      });
      check(
        "an unknown key is a 404, not the same answer as 'not wired up yet'",
        update.status === 404 && update.body.error === "NO_SUCH_SETTING",
        `HTTP ${update.status} ${String(update.body.error)}`,
      );

      // ---- the screen -----------------------------------------------------
      let screen = await admin.request("/admin/settings");
      check(
        "/admin/settings renders all three policy choices with their real costs",
        screen.status === 200 &&
          /only a new device/i.test(screen.text) &&
          /once a day/i.test(screen.text) &&
          /every sign-in after the first/i.test(screen.text),
        `HTTP ${screen.status}`,
      );
      check(
        "  ...and says plainly that stricter is not safer",
        /stricter is not safer/i.test(screen.text),
        "the honest warning is on the page",
      );
      // The phone-only row is a working toggle now, so there is no Not enabled row left
      // on this screen to assert. Section 5e checks the toggle, and the honest warning
      // that goes with it.

      screen = await teacher.request("/admin/settings");
      check(
        "  ...and a teacher gets no settings markup at all",
        screen.status === 307 || screen.status === 302,
        `HTTP ${screen.status}`,
      );
    } finally {
      // Never leave a stricter policy behind: it would turn every later sign-in in this
      // run, and every real one afterwards, into a staff queue.
      await admin.request("/api/admin/settings", {
        method: "PATCH",
        body: { key: "student_relogin_policy", value: original },
      });

      const restored = String((await db.rpc("ivb_get_setting" as never, { p_key: "student_relogin_policy" } as never)).data ?? "");
      check("the policy is put back the way it was found", restored === original, restored);
    }
  }

  /* ===== 5e. Phones only ================================================= */
  if (adminReachedIt) {
    section("5e. The phone-only switch, and what it is worth");

    const PHONE =
      "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36";
    const DESKTOP =
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

    const { data: subject } = await db
      .from("students")
      .select("id")
      .eq("roll_number", "21CS008")
      .maybeSingle();

    try {
      if (subject) {
        await db.from("device_rebind_requests").delete().eq("student_id", subject.id);
        await db.from("student_devices").delete().eq("student_id", subject.id);
      }

      // ---- off by default -------------------------------------------------
      let attempt = await new Session("desk-before")
        .as(DESKTOP)
        .request("/api/auth/login", { method: "POST", body: { identifier: "21CS008", secret: "4827" } });
      check(
        "with the switch off, a desktop signs in like anything else",
        attempt.body.status === "OK",
        String(attempt.body.status),
      );

      // ---- turn it on -----------------------------------------------------
      let update = await admin.request("/api/admin/settings", {
        method: "PATCH",
        body: { key: "student_mobile_only", value: true },
      });
      check(
        "the switch is now a real setting an admin can write",
        update.status === 200,
        `HTTP ${update.status}`,
      );

      // A desktop on a DIFFERENT device id: without the ordering below it would raise a
      // rebind request on its way to being refused.
      attempt = await new Session("desk-after")
        .as(DESKTOP)
        .request("/api/auth/login", {
          method: "POST",
          body: { identifier: "21CS008", secret: "4827", device_id: "e2e-some-desktop" },
        });
      check(
        "with it on, a desktop is turned away — right PIN and all",
        attempt.status === 403 && attempt.body.status === "DESKTOP_NOT_ALLOWED",
        `HTTP ${attempt.status} ${String(attempt.body.status)}`,
      );
      check(
        "  ...and is told to use a phone, not that its credentials were wrong",
        /phone/i.test(String(attempt.body.message)) &&
          !/invalid credentials/i.test(String(attempt.body.message)),
        String(attempt.body.message).slice(0, 60),
      );

      // THE ORDERING POINT. A desktop that will be refused regardless must not first queue
      // a rebind request whose only possible answer is no.
      const { count: queued } = await db
        .from("device_rebind_requests")
        .select("id", { count: "exact", head: true })
        .eq("student_id", subject!.id)
        .eq("status", "PENDING");
      check(
        "  ...and raised NO staff request — the queue stays about real device changes",
        (queued ?? 0) === 0,
        `${queued ?? 0} pending request(s)`,
      );

      // ---- a phone still gets in -------------------------------------------
      attempt = await new Session("phone-after")
        .as(PHONE)
        .request("/api/auth/login", { method: "POST", body: { identifier: "21CS008", secret: "4827" } });
      check(
        "a phone signs in exactly as before",
        attempt.body.status === "OK",
        String(attempt.body.status),
      );

      // ---- and the refusal costs nothing ------------------------------------
      for (let i = 0; i < 6; i += 1) {
        await new Session(`desk-repeat-${i}`)
          .as(DESKTOP)
          .request("/api/auth/login", { method: "POST", body: { identifier: "21CS008", secret: "4827" } });
      }
      attempt = await new Session("phone-final")
        .as(PHONE)
        .request("/api/auth/login", { method: "POST", body: { identifier: "21CS008", secret: "4827" } });
      check(
        "six desktop refusals do not lock the student out of their own phone",
        attempt.body.status === "OK",
        String(attempt.body.status),
      );

      // ---- set-secret is gated too -----------------------------------------
      attempt = await new Session("desk-back-door")
        .as(DESKTOP)
        .request("/api/auth/set-secret", {
          method: "POST",
          body: { identifier: "21CS008", current_secret: "4827", new_secret: "5193" },
        });
      check(
        "set-secret cannot be used to walk around the phone-only switch",
        attempt.status === 403 && attempt.body.status === "DESKTOP_NOT_ALLOWED",
        `HTTP ${attempt.status} ${String(attempt.body.status)}`,
      );

      // ---- the value has to be a real boolean --------------------------------
      update = await admin.request("/api/admin/settings", {
        method: "PATCH",
        body: { key: "student_mobile_only", value: "true" },
      });
      check(
        "a quoted true is refused — jsonb would store it, and a string is truthy everywhere",
        update.status === 400 && update.body.error === "BAD_VALUE",
        `HTTP ${update.status} ${String(update.body.error)}`,
      );

      // ---- and the screen says what it is worth -------------------------------
      const screen = await admin.request("/admin/settings");
      check(
        "the settings screen now shows a working toggle, not a Not enabled row",
        screen.status === 200 && /phones only/i.test(screen.text) && !/not enabled/i.test(screen.text),
        `HTTP ${screen.status}`,
      );
      check(
        "  ...and admits the User-Agent can be changed in two clicks",
        /two clicks/i.test(screen.text) && /iPads/i.test(screen.text),
        "the honest limitation is on the page",
      );
    } finally {
      // Leaving this on would turn away every desktop sign-in after this run, including the
      // rest of this one.
      await admin.request("/api/admin/settings", {
        method: "PATCH",
        body: { key: "student_mobile_only", value: false },
      });
      const off = (await db.rpc("ivb_get_setting" as never, { p_key: "student_mobile_only" } as never)).data;
      check("the phone-only switch is put back off", off === false, String(off));

      if (subject) {
        await db.from("device_rebind_requests").delete().eq("student_id", subject.id);
        await db.from("student_devices").delete().eq("student_id", subject.id);
      }
      await db.from("login_attempts").delete().eq("outcome", "MOBILE_ONLY_REFUSED");
    }
  }

  /* ===== 5d. A lecture that requires a face ============================== */
  section("5d. A lecture requiring a face, with no provider connected");

  {
    const { data: faceFaculty } = await db.from("faculty").select("id").eq("staff_code", "FAC-001").single();
    const start = Date.now();

    const { data: faceLecture } = await db
      .from("guest_lectures")
      .insert({
        title: "E2E face-required lecture",
        faculty_id: faceFaculty!.id,
        start_at: new Date(start - 30 * 60 * 1000).toISOString(),
        end_at: new Date(start + 2 * 60 * 60 * 1000).toISOString(),
        attendance_threshold: 75,
        status: "ACTIVE",
        require_face_verification: true,
      })
      .select("id")
      .single();

    const faceLectureId = faceLecture!.id;

    try {
      // THE POINT OF THIS SECTION. A lecture that ASKED for a face and cannot be satisfied
      // must fail closed. NOT_ENABLED means "this lecture did not ask" and is skipped; a
      // synthetic pass here would be the single worst bug in the system.
      let attempt = await student.request("/api/attendance/punch-in", {
        method: "POST",
        body: { lecture_id: faceLectureId },
      });
      check(
        "a face-required lecture refuses the join while no provider is connected",
        attempt.status === 403 && attempt.body.error === "VERIFICATION_FAILED",
        `HTTP ${attempt.status} ${String(attempt.body.error)}`,
      );
      check(
        "  ...and says WHICH check refused, so the screen can act on it",
        attempt.body.reason === "FACE_NOT_CONFIGURED",
        String(attempt.body.reason),
      );

      const chain = (attempt.body.verification as Array<Record<string, unknown>>) ?? [];
      const face = chain.find((row) => row.method === "FACE");
      check(
        "  ...and the FACE link reports FAIL, never NOT_ENABLED, for a lecture that asked",
        face?.status === "FAIL",
        `FACE=${String(face?.status)}`,
      );

      // No interval may exist. A refusal that still opened one would accrue time.
      const { count: opened } = await db
        .from("attendance_sessions")
        .select("id", { count: "exact", head: true })
        .eq("guest_lecture_id", faceLectureId);
      check(
        "  ...and nothing was opened — a refused join earns no seconds",
        (opened ?? 0) === 0,
        `${opened ?? 0} attendance session(s)`,
      );

      // The camera route must refuse too, rather than record a pass nothing produced.
      attempt = await student.request("/api/face/check", {
        method: "POST",
        body: {
          lecture_id: faceLectureId,
          occasion: "PUNCH_IN",
          images: ["data:image/jpeg;base64,/9j/4AAQSkZJRg=="],
        },
      });
      check(
        "the face check itself refuses rather than recording a pass nothing produced",
        attempt.status === 501 && attempt.body.error === "FACE_NOT_CONFIGURED",
        `HTTP ${attempt.status} ${String(attempt.body.error)}`,
      );

      // And no field in the body can talk the chain round.
      attempt = await student.request("/api/attendance/punch-in", {
        method: "POST",
        body: {
          lecture_id: faceLectureId,
          face_verified: true,
          faceVerified: true,
          verification: [{ method: "FACE", status: "PASS" }],
          liveness_score: 100,
        },
      });
      check(
        "no forged verification field talks the chain round",
        attempt.status === 403 && attempt.body.reason === "FACE_NOT_CONFIGURED",
        `HTTP ${attempt.status} ${String(attempt.body.reason)}`,
      );
    } finally {
      const { data: sessions } = await db
        .from("attendance_sessions")
        .select("id")
        .eq("guest_lecture_id", faceLectureId);
      const ids = (sessions ?? []).map((row) => row.id);
      if (ids.length > 0) {
        await db.from("verification_events").delete().in("attendance_session_id", ids);
        await db.from("attendance_intervals").delete().in("attendance_session_id", ids);
        await db.from("attendance_sessions").delete().in("id", ids);
      }
      await db.from("face_verification_checks").delete().eq("guest_lecture_id", faceLectureId);
      await db.from("guest_lectures").delete().eq("id", faceLectureId);
    }
  }

  /* ===== 6. A full attendance session ==================================== */
  section("6. Punch in, beat, lose verification, lunch, punch out");

  const { data: facultyRow } = await db.from("faculty").select("id").eq("staff_code", "FAC-001").single();
  const { data: studentRow } = await db.from("students").select("id").eq("roll_number", "21CS019").single();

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
    await restoreAdmin2fa();
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch(async (error) => {
  console.error("\nWalkthrough failed:", error);
  // A run that dies halfway must not leave a real administrator locked out of their own
  // account. That is the whole reason the snapshot exists.
  await restoreAdmin2fa().catch(() => {});
  process.exit(1);
});
