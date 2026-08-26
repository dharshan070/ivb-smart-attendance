/**
 * DEV-ONLY SEED DATA.
 *
 * This file is not imported by the application. It lives outside src/, it refuses to run
 * unless IVB_ENABLE_DEV_TOOLS=true, and it refuses outright when NODE_ENV=production.
 * Nothing in the attendance path can reach it.
 *
 *   npm run seed          seed the reference lecture at today 10:00-17:00 IST
 *   npm run seed -- --live   ...and shift it so it is running right now, for a demo
 *
 * Re-running is safe: every row is upserted on its natural key.
 */

import { config } from "dotenv";

config({ path: ".env.local" });

import { createClient } from "@supabase/supabase-js";

import { hashSecret } from "../src/lib/crypto";
import { localInputToInstant } from "../src/lib/time";
import type { Database } from "../src/lib/database.types";

/* ---------------------------------------------------------------------------
   Guards
   --------------------------------------------------------------------------- */

if (process.env.NODE_ENV === "production") {
  throw new Error("Refusing to seed: NODE_ENV is production.");
}
if (process.env.IVB_ENABLE_DEV_TOOLS !== "true") {
  throw new Error("Refusing to seed: set IVB_ENABLE_DEV_TOOLS=true in .env.local first.");
}

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  throw new Error("NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set in .env.local.");
}

const db = createClient<Database>(url, key, { auth: { persistSession: false } });
const live = process.argv.includes("--live");

/* ---------------------------------------------------------------------------
   Dev credentials — printed at the end, and true only of seeded accounts.
   --------------------------------------------------------------------------- */

const ADMIN = { name: "Meera Krishnan", email: "admin@ivb.edu", code: "FAC-000", password: "Chalkboard-Ledger-2026" };
const FACULTY_A = { name: "Ananya Rao", email: "ananya.rao@ivb.edu", code: "FAC-001", password: "Distributed-Systems-77" };
const FACULTY_B = { name: "Vikram Iyer", email: "vikram.iyer@ivb.edu", code: "FAC-002", password: "Kernel-Panic-Monday-8" };
const STUDENT_PIN = "4827";

const STUDENT_NAMES = [
  "Aarav Menon", "Diya Krishnan", "Rohan Pillai", "Sneha Nair", "Karthik Subramanian",
  "Ananya Raghavan", "Vikram Balaji", "Meera Sundaram", "Arjun Venkatesh", "Priya Chandran",
  "Nikhil Ramesh", "Kavya Anand", "Siddharth Naidu", "Ishita Bhatt", "Rahul Varma",
  "Tanvi Deshpande", "Aditya Kulkarni", "Nandini Iyer", "Harish Gopal", "Lakshmi Prasad",
];

async function main() {
  console.log("Seeding IVB Smart Attendance (development data)\n");

  /* ---- Staff ------------------------------------------------------------ */
  const staff = [
    { ...ADMIN, base_role: "admin" as const, department: "Administration" },
    { ...FACULTY_A, base_role: "faculty" as const, department: "Computer Science" },
    { ...FACULTY_B, base_role: "faculty" as const, department: "Computer Science" },
  ];

  const staffIds = new Map<string, string>();

  for (const person of staff) {
    const { data, error } = await db
      .from("faculty")
      .upsert(
        {
          full_name: person.name,
          email: person.email,
          staff_code: person.code,
          department: person.department,
          base_role: person.base_role,
          status: "active",
        },
        { onConflict: "staff_code" },
      )
      .select("id")
      .single();

    if (error) throw error;
    staffIds.set(person.code, data.id);

    await db.from("auth_credentials").upsert(
      {
        principal_type: "faculty",
        principal_id: data.id,
        secret_type: "PASSWORD",
        secret_hash: await hashSecret(person.password),
        // Seeded staff are ready to sign in. In production an admin issues a single-use
        // invite and must_reset stays true until the person sets their own password.
        must_reset: false,
      },
      { onConflict: "principal_type,principal_id" },
    );

    console.log(`  staff    ${person.code}  ${person.name.padEnd(18)} ${person.base_role}`);
  }

  const adminId = staffIds.get(ADMIN.code)!;
  const facultyAId = staffIds.get(FACULTY_A.code)!;
  const facultyBId = staffIds.get(FACULTY_B.code)!;

  /* ---- Students --------------------------------------------------------- */
  for (let index = 0; index < STUDENT_NAMES.length; index += 1) {
    const roll = `21CS${String(index + 1).padStart(3, "0")}`;

    const { data, error } = await db
      .from("students")
      .upsert(
        {
          roll_number: roll,
          full_name: STUDENT_NAMES[index]!,
          department: "Computer Science",
          class_name: "III CSE-B",
          email: `${roll.toLowerCase()}@student.ivb.edu`,
          status: "active",
        },
        { onConflict: "roll_number" },
      )
      .select("id")
      .single();

    if (error) throw error;

    await db.from("auth_credentials").upsert(
      {
        principal_type: "student",
        principal_id: data.id,
        secret_type: "PIN",
        secret_hash: await hashSecret(STUDENT_PIN),
        // 21CS001 keeps must_reset = true so the forced first-login change is exercisable.
        // The rest are ready to sign in, which is a convenience of the SEED, not of the
        // product: a real student is issued a PIN by staff and must change it on first use.
        must_reset: roll === "21CS001",
      },
      { onConflict: "principal_type,principal_id" },
    );

    // A seeded student signs in fresh, from whatever browser the demo is being run in.
    // Leaving an earlier run's device bound would meet the next person with "ask staff to
    // approve this device" and no staff member around to do it.
    //
    // Only ever here, in the dev-only seed: in production a binding is retired through the
    // approval flow, which keeps the history. This throws it away, which is precisely why
    // it must never run against real data.
    await db.from("device_rebind_requests").delete().eq("student_id", data.id);
    await db.from("student_devices").delete().eq("student_id", data.id);
  }
  console.log(`  students 21CS001-21CS0${STUDENT_NAMES.length}  PIN ${STUDENT_PIN}  (21CS001 must change it on first login)`);
  console.log("  device bindings cleared — every seeded student signs in as if on a new phone");

  /* ---- One delegated capability, so the grant path is exercised --------- */
  const { data: grantResult, error: grantError } = await db.rpc("ivb_set_capability" as never, {
    p_actor_id: adminId,
    p_faculty_id: facultyBId,
    p_capability_code: "VIEW_ALL_REPORTS",
    p_enabled: true,
  } as never);
  if (grantError) throw grantError;
  console.log(`  grant    VIEW_ALL_REPORTS -> ${FACULTY_B.name}  (${JSON.stringify(grantResult)})`);

  /* ---- The reference lecture -------------------------------------------- */
  // 10:00-17:00 with a 13:00-14:00 lunch = 420 raw - 60 lunch = 360 countable minutes.
  // At 75% that is 270 minutes. The system derives those numbers; they are not stored.
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());

  let startAt = localInputToInstant(`${today}T10:00`);
  let endAt = localInputToInstant(`${today}T17:00`);
  let lunchStart = localInputToInstant(`${today}T13:00`);
  let lunchEnd = localInputToInstant(`${today}T14:00`);

  if (live) {
    // Same 7-hour shape with the same 1-hour lunch, anchored so that "now" sits one hour in.
    const now = Date.now();
    startAt = new Date(now - 60 * 60 * 1000).toISOString();
    endAt = new Date(now + 6 * 60 * 60 * 1000).toISOString();
    lunchStart = new Date(now + 2 * 60 * 60 * 1000).toISOString();
    lunchEnd = new Date(now + 3 * 60 * 60 * 1000).toISOString();
  }

  const { data: existing } = await db
    .from("guest_lectures")
    .select("id")
    .eq("title", "Building Scalable Systems with Go")
    .maybeSingle();

  const lecture = {
    title: "Building Scalable Systems with Go",
    description: "A full-day guest lecture on designing and operating distributed systems.",
    faculty_id: facultyAId,
    start_at: startAt,
    end_at: endAt,
    lunch_start_at: lunchStart,
    lunch_end_at: lunchEnd,
    attendance_threshold: 75,
    status: "SCHEDULED" as const,
    // Architected for, not faked. Both modules return NOT_ENABLED until their phase.
    require_network_verification: false,
    require_face_verification: false,
  };

  const { data: saved, error: lectureError } = existing
    ? await db.from("guest_lectures").update(lecture).eq("id", existing.id).select("id").single()
    : await db.from("guest_lectures").insert(lecture).select("id").single();

  if (lectureError) throw lectureError;

  console.log(`\n  lecture  "${lecture.title}"`);
  console.log(`           ${startAt}  ->  ${endAt}`);
  console.log(`           lunch ${lunchStart} -> ${lunchEnd}, threshold 75%`);
  console.log(`           id ${saved.id}${live ? "  (shifted to run right now)" : ""}`);

  console.log(`
Development sign-ins — all three from the SAME page, /login:

  Student    21CS002          PIN ${STUDENT_PIN}
  Faculty    ${FACULTY_A.email}   ${FACULTY_A.password}
  Faculty    ${FACULTY_B.email}   ${FACULTY_B.password}   (granted VIEW_ALL_REPORTS)
  Admin      ${ADMIN.email}         ${ADMIN.password}   (will be forced into 2FA enrolment)

  21CS001 is deliberately left needing a PIN change on first login.
`);
}

main().catch((error) => {
  console.error("\nSeed failed:", error instanceof Error ? error.message : error);
  process.exit(1);
});
