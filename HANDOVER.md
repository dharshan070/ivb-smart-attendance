# Handover — read this first

**For whoever picks this up next, human or AI.** It exists so you do not spend an hour
rediscovering what is already decided.

**Live: https://ivb-smart-attendance.vercel.app**

---

## Start here — the first three things to do

1. **Regenerate the TypeScript types.** Migrations 28–33 added `student_devices`,
   `device_rebind_requests`, `app_settings`, `face_verification_checks.metadata` and two
   columns on `app_sessions`. `src/lib/database.types.ts` predates all of it. Use the
   Supabase MCP `generate_typescript_types` and write the whole file.
2. **Commit.** The repo has exactly ONE commit — the `create-next-app` scaffold. Everything
   since exists only in the working tree. Branch off `master` first.
3. **Then task 1 below** — wiring the device check into the login route.

Migrations are already dumped: all 33 are in `supabase/migrations/`, verified present.

⚠️ **Only run ONE agent session against this folder.** Two sessions collided on
2026-08-26 and corrupted `.env.local` — a comment lost its `#` and the Face++ keys were
duplicated. It has been repaired, but the lesson stands.

🔑 **Both the Supabase secret key and the Face++ credentials have appeared in chat
transcripts.** The `sb_secret_` key is individually revocable on the API Keys page without
touching campusforge — rotate it, update `.env.local` and Vercel, delete the old one. The
legacy `service_role` JWT from earlier is also still valid and still unrevoked; see the
"still owed" list below.

---

## What this is

Guest-lecture attendance where **attendance is earned time, not a punch-in**. A student's
percentage rises only while the server has confirmed, moment by moment, that they are
present.

The standing rules are in [CLAUDE.md](CLAUDE.md) — read them, they override convenience.
The full original spec is `ivb-smart-attendance.prompt.json`.

---

## Where things stand

| Phase | State |
| --- | --- |
| 0–6 | ✅ Done, deployed, tested against the live site |
| 7 — face verification + device binding | 🟡 **In progress — this is where you are** |
| 8 — final hardening, mobile checks | ⬜ Partly done (rate limits ✅, secret scan ✅, 360px ✅) |

### Phase 7, precisely

**Done and tested:**

- Device binding: `student_devices`, `device_rebind_requests`, `app_settings`, the
  `APPROVE_DEVICE_REBIND` capability, and `ivb_check_student_device()` which is the whole
  login gate in one function. **16/16 tests** — `select * from ivb_test_device_binding()`
- Three re-login policies, switchable by an admin without a deploy:
  `DEVICE_CHANGE_ONLY` (default), `ONCE_PER_DAY`, `ANY_RELOGIN`
- Face++ adapter (`src/lib/verification/face/facepp.ts`) — enrol, verify, deleteTemplate,
  FaceSet registration, retry-on-throttle, two-frame liveness challenge
- `ivb_face_calibration` view, for turning the guessed threshold of 80 into a real one

**Not done — the next tasks, roughly in order:**

1. **Wire `ivb_check_student_device` into `src/app/api/auth/login/route.ts`.**
   Compute a device fingerprint server-side from stable request signals plus a
   `localStorage` random id, then `keyedHash` it (same discipline as
   `login_attempts.identifier_hash`). Return `DEVICE_NOT_BOUND` as a distinct status.
   **Do not increment `failed_attempts` for it** — a student with a new phone must not be
   locked out on top of being blocked, and the lockout would hide the real cause.
2. **Student screen** for "your device is not recognised — ask staff", showing the pending
   request.
3. **Staff approval queue** — `ivb_list_rebind_requests` / `ivb_decide_rebind` exist and are
   tested; this is UI plus two routes, gated on `APPROVE_DEVICE_REBIND`.
4. **Admin settings screen** — `ivb_list_settings` / `ivb_set_setting` exist. This is the
   on/off switch the user explicitly asked for.
5. **Camera capture** — `getUserMedia`, two frames ~1.5s apart for the liveness challenge.
   Downscale to 720px long edge, JPEG 0.85. Keep `<input type="file" capture="user">` as a
   fallback. IVB is on its own domain so the camera genuinely works here.
6. **Mobile-only enforcement** — setting exists (`student_mobile_only`), nothing reads it yet.
7. **The acceptance tests** in §11 of `IVBPHASE7FACEPROMPT.md`, especially **"punch-in with a
   different person's face fails"**. A system that only proves it says yes proves nothing.

---

## Decisions already made — do not silently reopen

| Decision | Why |
| --- | --- |
| **Face++, not AWS Rekognition** | User's prototype already used it; free tier testable today. The AWS adapter still exists and is registered — swapping is one env var |
| **⚠️ Face++ stores biometrics on Megvii's servers in China** | `face_templates.embedding` holds a *pointer*, not an embedding. Under India's DPDP Act this is a legal question the college must answer before real students use it. **Flagged repeatedly; still unanswered** |
| Match threshold **80** | A guess, labelled as one. Calibrate via `ivb_face_calibration` after a few hundred real checks |
| Liveness is a **two-frame challenge** | Defeats a printed photo, **not** a video replay. Face++ silent liveness is a paid SDK. Never describe it as certified |
| RLS: on, **zero policies**, everywhere | No Supabase Auth means no `auth.uid()` for a policy to match. Deny-all is stronger. The 14 INFO advisories are intended |
| Attendance writes live in **PL/pgSQL**, never TypeScript | `ivb_punch_in`, `ivb_heartbeat`, `ivb_punch_out`. One transaction each, so `now()` is Postgres's clock and concurrent punch-ins collide on a unique index |
| Sweeper runs via **pg_cron**, not Vercel cron | Adding a Vercel cron would double it up |
| Database is **shared with campusforge** | Never touch its tables (`profiles`, `skills`, `events`, `teams`…) or its functions (`is_faculty`, `shares_team_with`…). Its advisor warnings are not ours |

### Still owed by the human

1. **Face++ vs self-hosted** — the DPDP question above.
2. **Paid Face++ QPS.** The free tier is 3 QPS shared with every other free user. A full
   class cannot punch in simultaneously without it.
3. **Wi-Fi controller details** — see [IT-REQUIREMENTS.md](IT-REQUIREMENTS.md). This is the
   only thing that can make attendance survive a locked phone. Nothing else can.
4. **Retention** — nothing expires `face_verification_checks` or deactivates templates when
   a student leaves.
5. **Rotate the legacy Supabase key.** A `service_role` JWT was pasted into a chat and is
   still valid. The app now uses a new `sb_secret_` key, but the old one has not been
   revoked — that needs "Disable JWT-based API keys", which also kills the `anon` key that
   campusforge probably uses. Check campusforge first.

---

## Gotchas that cost real time — do not rediscover these

- **`client.rpc` must be called as a method.** Lifting it into a variable loses `this` and
  every RPC in the system fails with `Cannot read properties of undefined (reading 'rest')`.
  It compiles perfectly. See the comment in `src/lib/supabase/rpc.ts`.
- **Windows CRLF gets into env vars.** `grep | cut` on `.env.local` drags a `\r` along, and
  a 221-character key silently fails. Trim in Node, and verify length after setting.
- **Scripts need `tsx --conditions=react-server`** or `server-only` throws outside Next.js.
  Already in the npm scripts.
- **`next dev` appends to CLAUDE.md** unless `agentRules: false` in `next.config.ts`. It is
  set. Leave it set — CLAUDE.md is the spec, not a scratch file.
- **`now()` is the transaction timestamp.** Correct for production, but it means a SQL test
  cannot simulate time passing by calling a function twice. Back-date `start_time` /
  `last_heartbeat_at` instead. Every test harness here does this.
- **The e2e script trips its own rate limiter.** It clears its login noise at the start; if
  you add failing-login tests, keep that.
- **`vercel env add` hides what you paste.** A failed paste stores an empty value silently.
  Always verify with `vercel env pull` afterwards.

---

## Verify everything still works

```bash
npm run check:key      # is the database key valid?
npm run test           # ~114 assertions across the SQL suites
npm run build && npm run check:bundle
npm run e2e            # 29 checks against localhost
IVB_E2E_BASE_URL=https://ivb-smart-attendance.vercel.app npm run e2e
```

Test suites live in the database as functions, each self-cleaning:

```sql
select * from ivb_test_attendance();            -- the worked examples
select * from ivb_test_heartbeat_protocol();    -- grace window, splits, lunch
select * from ivb_test_faculty_control();       -- ownership, stopping early
select * from ivb_test_network_verification();  -- campus CIDR
select * from ivb_test_rate_limits();           -- lockout + heartbeat throttle
select * from ivb_test_device_binding();        -- Phase 7 so far
```

---

## Accounts

| Role | Sign in with |
| --- | --- |
| Student | `21CS002` … `21CS020` / PIN `4827` |
| Faculty | `ananya.rao@ivb.edu` / `Distributed-Systems-77` |
| Faculty + one delegated screen | `vikram.iyer@ivb.edu` / `Kernel-Panic-Monday-8` |
| Admin | `admin@ivb.edu` / `Chalkboard-Ledger-2026` — demands 2FA enrolment |

`21CS001` is deliberately left needing a PIN change on first sign-in.

Re-seed with `npm run seed`. Add `-- --live` to shift the lecture so it is running now.

---

## Where the secrets are

- `.env.local` — local dev. Gitignored. Holds the Supabase key, hash pepper, TOTP key, and
  the Face++ key and secret
- **Vercel production** — same values minus the Face++ ones, which are **not yet set there**.
  Add them before face verification can work on the live site
- `IVB_FACE_PROVIDER` is `none` in both. Set it to `facepp` **only once the camera screen
  exists**, or students will be blocked from lectures requiring face with no way to register
