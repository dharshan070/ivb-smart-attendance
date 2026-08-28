# Handover — read this first

**For whoever picks this up next, human or AI.** It exists so you do not spend an hour
rediscovering what is already decided.

**Live: https://ivb-smart-attendance.vercel.app**

---

## Start here

Done on 2026-08-26, so do not redo them:

- **Types regenerated** — `src/lib/database.types.ts` now knows `student_devices`,
  `device_rebind_requests`, `app_settings` and the rest.
- **Committed.** `ca8d31f` imports the whole project onto `master`. It is no longer true
  that the work exists only in a working tree.
- **Migrations dumped.** All **35** are in `supabase/migrations/`. The earlier note in this
  file claiming 33 were "verified present" was wrong: 28–33 existed only inside Supabase
  and were dumped after the fact.
- **Task 1 — the login gate — is wired and tested.** See below.
- **Task 2 — the student "device not recognised" screen — is built and tested.** See below.
- **Task 3 — the staff device-change queue — is built and tested.** See below.
- **Task 4 — the admin settings screen — is built and tested.** See below.
- **Task 5 — camera capture — is built.** See below, including what is NOT yet verified.
- **Task 6 — the camera wired into punch-in, resume and punch-out.** See below.
- **Task 7 — mobile-only enforcement.** See below. **Every switch in `app_settings` is now
  enforced**, so nothing on the settings screen is a placeholder any more.
- **Task 8 — the acceptance tests.** `tests/acceptance.test.ts`. Written from CLAUDE.md,
  because the document that was supposed to define them is not in this repo.
- **Phase 8 — the mobile pass.** The staff shell was unusable on a phone. See below.
- **The admin 2FA "invalid OTP" report is diagnosed and fixed.** See *Two-factor
  authentication* below — the TOTP maths was never wrong, and `npm run e2e` was the thing
  breaking authenticators.

**Phase 7 has nothing buildable left in it.** What remains is a decision, not a commit:
the Face++ / DPDP question below. Until somebody answers it, `IVB_FACE_PROVIDER` stays
`none` and the one acceptance test that matters most stays skipped.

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
| 7 — face verification + device binding | ✅ Built and tested. **Not switchable on** until the DPDP question below is answered |
| 8 — final hardening, mobile checks | 🟡 Rate limits ✅, secret scan ✅, 360px ✅ **(staff shell fixed — see below)**. Remaining: deploy |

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
- **The login gate is wired.** `ivb_check_student_device` runs in both `/api/auth/login`
  and `/api/auth/set-secret`, for students only, after the PIN is verified. See
  `src/lib/auth/device.ts` (server) and `src/lib/auth/device-id.ts` (browser).
  Migration 34 makes `DEVICE_NOT_BOUND` a recordable outcome that the lockout ignores —
  `select * from ivb_test_device_login_gate()`, plus 5 e2e checks
- **The student screen.** `/login/device` (`src/app/login/device/`), reachable with no
  session, covering all three states: waiting for staff, approved, and "this browser will
  not store an id". It shows the live status of the student's own pending request and
  flips to "approved" by itself — it polls `/api/auth/device-status` every 15s while
  something can still change, and stops once it cannot.

  **How it knows which request is theirs, without a session:** the sign-in endpoint leaves
  an httpOnly cookie (`ivb_device_notice`, 30 min) holding just the request id. Not a
  query parameter — that would put an internal id in browser history and in screenshots.
  The note grants nothing: it answers "has staff decided yet?" about one request and
  nothing else. `src/lib/auth/device-notice.ts` is pure and unit-tested, because a value
  that survives its parser goes on to be a primary-key lookup.

  The refusal response itself now carries **only** `status` and `message` — the request
  id, the kind, the fingerprint and the policy all stay server-side
- **The staff queue.** `/admin/devices`, gated on `APPROVE_DEVICE_REBIND` — so an admin can
  hand it to whoever staffs the department office without handing over anything else.
  `GET /api/admin/device-requests` (add `?include_decided=1` for history) and
  `POST /api/admin/device-requests/[id]` with `{ approve, note }`.

  The card shows the student, what they are asking for, when, a **coarse** reading of the
  user-agent ("Android · Chrome", full string on hover), and how many times that account has
  moved device before — two or more raises a warning, because repeated moves are what a
  shared account looks like. It says out loud that the real check is the person in front of
  you. **The fingerprint is never rendered or returned**: it is a keyed hash, it would mean
  nothing to a human, and showing it would put the value to replay on a screen in a public
  office
- **The settings screen.** `/admin/settings` plus `GET`/`PATCH /api/admin/settings`.
  **Administrator only, deliberately not a delegable capability** — the device queue is what
  you hand to the office; this decides how much work that queue gets, for every student at
  once.

  `student_relogin_policy` is live: choosing an option changes `ivb_check_student_device`
  on the very next sign-in, with no deploy and nobody signed out. The screen states the cost
  of each choice and says outright that **stricter is not safer** — what shows an account is
  not being lent out is the device, which all three options already pin.

  `student_mobile_only` renders as a **disabled `NotEnabledControl`**, and `PATCH` refuses
  it with `NOT_ENABLED`. Nothing reads that row, so a working toggle would be a fake
  feature in the exact sense rule 9 forbids. `src/lib/auth/settings.ts` holds the
  `implemented` flag — **flip it in the same change that makes something read the value,
  not before.** An unknown key is a separate answer (`404 NO_SUCH_SETTING`), because "there
  is no such setting" and "that one does nothing yet" send an admin to different places
- **Camera capture.** `src/components/face/CameraCapture.tsx`, wired into face registration
  on `/student/profile`. Two frames about 1.5s apart with a "turn your head slightly"
  prompt between them — that prompt IS the liveness story, because two identical frames are
  a photograph held up to the lens. Downscaled to 720px on the long edge, JPEG 0.85, posted
  as data URLs to `/api/face/register` and dropped.

  `<input type="file" capture="user">` is kept as a fallback and is **labelled honestly**:
  one still, so it cannot support the two-frame challenge, and `liveness: false` travels
  with it. Consent gates the camera itself, not just the storage.

  `stopCamera()` runs on success, on failure, on unmount, and before the upload rather than
  after — a component that leaves a track live leaves a light on someone's phone.

  ⚠️ **Not yet verified in a browser.** Reaching this UI needs `IVB_FACE_PROVIDER` set, and
  setting it is the decision blocked on the DPDP question. What IS verified: it typechecks,
  lints, builds, the provider-`none` path still renders the disabled "not available" notice
  (checked in a real browser), and `fitWithin` — the geometry that fails silently — has 7
  unit tests. **Someone with a camera and a connected provider still needs to point it at a
  face.**
- **The camera in the live session.** `punch-in` and `punch-out` now return `reason` and the
  whole `verification` chain on a 403, instead of a bare "verification did not pass" — a
  student could not act on the old message, and the three common causes need three
  different actions.

  `LiveSession` branches on it: **only `FACE_CHECK_REQUIRED` opens a camera.**
  `FACE_NOT_REGISTERED` and `FACE_NO_CONSENT` link to the profile instead, because
  photographing yourself again cannot fix either, and a Verify button there would have a
  student retry against a check that can never pass. Everything else falls through to the
  words `PAUSE_REASONS` already holds.

  The occasion (`PUNCH_IN` / `RESUME` / `PUNCH_OUT`) is **recorded when the refusal
  arrives, not reconstructed afterwards** — deriving it from `interval_open` gets punch-out
  and resume the wrong way round in exactly the case that matters, a student trying to
  leave a lecture they are still counted in
- **Phone-only sign-in.** `student_mobile_only` is enforced for students in
  `/api/auth/login` and `/api/auth/set-secret`. `src/lib/auth/mobile.ts` holds the check and
  a long comment on what it is worth: it stops a class opening the site on the lab desktops,
  and it does not stop anyone who opens developer tools. A unit test asserts that Chrome
  device-emulation defeats it, so nobody later reads a green suite as proof it is a
  security control.

  It is **not** in the verification chain, deliberately — the chain decides whether time
  accrues, and a string the client picks has no business in that decision. It runs at
  sign-in only, where the worst it does is make somebody move to another device.

  It sits **ahead of the device check**, so a desktop that will be refused anyway never
  first raises a rebind request whose only possible answer is no.

  ⚠️ **A modern iPad reports itself as a Mac and is therefore refused.** There is no
  reliable server-side way to tell it from a MacBook, and a client-supplied "I am a tablet"
  flag would be self-certification. The screen says so.

  Migration 36 makes `MOBILE_ONLY_REFUSED` recordable and uncountable — the same bargain
  migration 34 struck for `DEVICE_NOT_BOUND`
- **The acceptance suite** — `tests/acceptance.test.ts`, checking the ten rules as
  properties of the whole system rather than of a list somebody remembered to update.

  It found one real gap while being written. The RLS leak test in `engine.test.ts` names
  **eight** tables from phases 0-6; six Phase 7 tables had been added since without joining
  it, including `face_templates` and `student_devices`. They were not actually leaking —
  deny-all was on — but nothing was checking. The new version **discovers** IVB's tables
  from the catalogue (migration 37) and asserts deny-all and no-leak over all of them, so
  the next table is covered on the day it is created.

  Also covered: `countable_seconds` defined exactly once and not reimplemented in
  TypeScript, every `built: true` admin screen having a page on disk, every capability the
  nav offers existing in the database, no naive `timestamp` columns, and nothing formatting
  a date without `DISPLAY_TIME_ZONE`.

  ⚠️ **One test is skipped, deliberately and visibly**: *punch-in with a different
  person's face fails*. It cannot run without a provider and it cannot be faked — a stub
  returning "no match" would assert the stub, and one returning "match" would be the most
  dangerous file in the repository. The test names itself, says why, and says what to do

**Not done — the next tasks, roughly in order:**

1. **The acceptance tests**, especially **"punch-in with a different person's face fails"**.
   A system that only proves it says yes proves nothing. ⚠️ These were specified in §11 of
   `IVBPHASE7FACEPROMPT.md`, **which is not in this repo** — see "Missing" below.

---

## Two-factor authentication — the "correct OTP is rejected" report

**The TOTP implementation was not the problem.** It is RFC 6238, SHA1, 6 digits, 30s,
±1 step of drift, and `tests/totp.test.ts` now proves every part of it — including leading
zeros, expiry, cross-account isolation, and that the provisioning URI advertises exactly
the parameters the server verifies against. The code is a string from the input box to the
comparison; nothing coerces it to a number.

### Root cause — two separate things, neither of them the algorithm

**1. `npm run e2e` was destroying the administrator's enrolment.** The harness needs to
enrol 2FA from scratch, because it cannot generate codes for a secret it has never seen.
It did that by permanently nulling `totp_secret_encrypted`, `totp_enrolled_at` and all ten
`recovery_codes_hashed` for `admin@ivb.edu` — with no restore. Anyone who had paired a
real authenticator with that account found every code rejected as `INVALID` from the next
e2e run onwards, and nothing in the product could explain why. **This is the one mechanism
in the repo that turns a working authenticator into an invalid one.**

**2. The account in the report does not exist.** `sunanda.venkat5@gmail.com` is not in
`faculty`. The only accounts are `admin@ivb.edu`, `ananya.rao@ivb.edu` and
`vikram.iyer@ivb.edu`. An unknown email is refused by `/api/auth/login` with the generic
`INVALID` **before 2FA is ever reached** — so it reads as a rejected OTP, but the second
factor was never involved.

⚠️ **There is no email-delivered OTP in this system, and never has been.** No SMTP, no
SendGrid, no Twilio — check for yourself. The second factor is an authenticator app paired
from a QR code shown once at enrolment. Expecting a code to arrive by email will always
look like "the OTP is being rejected".

### What was fixed

- **`scripts/e2e.ts` now BORROWS the enrolment and hands it back**, including when the run
  fails partway (`restoreAdmin2fa`, called from the cleanup `finally` and from the
  top-level `catch`).
- **`npm run admin:2fa-reset -- <email> --confirm [--new-password]`** — break glass for a
  locked-out sole administrator. The in-product path (Admin → Staff → Reset access, "also
  clear their authenticator") is still the normal one and is better, because it is audited
  against the admin who did it — but it needs a SECOND admin, and there is only one. This
  needs the service-role key instead, writes a `TOTP_RESET_BREAK_GLASS` audit row, and
  revokes the account's live sessions. **It does not weaken 2FA**: the next sign-in returns
  `ENROL_2FA_REQUIRED` and no session is promoted until a code verifies.

### Re-enrolment step — required once, now

`admin@ivb.edu` was left holding a secret from an e2e run that nobody has, so it has been
cleared. **Sign in with the password below and you will be walked through pairing an
authenticator**: scan the QR, save the ten recovery codes, enter a code. Nothing else is
needed, and 2FA is never skipped.

To use a different email, create it in Admin → Staff first — this tool deliberately will
not conjure an account.

---

## Decisions already made — do not silently reopen

| Decision | Why |
| --- | --- |
| **Face++, not AWS Rekognition** | User's prototype already used it; free tier testable today. The AWS adapter still exists and is registered — swapping is one env var |
| **⚠️ Face++ stores biometrics on Megvii's servers in China** | `face_templates.embedding` holds a *pointer*, not an embedding. Under India's DPDP Act this is a legal question the college must answer before real students use it. **Flagged repeatedly; still unanswered** |
| Match threshold **80** | A guess, labelled as one. Calibrate via `ivb_face_calibration` after a few hundred real checks |
| Liveness is a **two-frame challenge** | Defeats a printed photo, **not** a video replay. Face++ silent liveness is a paid SDK. Never describe it as certified |
| RLS: on, **zero policies**, everywhere | No Supabase Auth means no `auth.uid()` for a policy to match. Deny-all is stronger. The 19 INFO advisories are intended |
| Attendance writes live in **PL/pgSQL**, never TypeScript | `ivb_punch_in`, `ivb_heartbeat`, `ivb_punch_out`. One transaction each, so `now()` is Postgres's clock and concurrent punch-ins collide on a unique index |
| Sweeper runs via **pg_cron**, not Vercel cron | Adding a Vercel cron would double it up |
| Database is **shared with campusforge** | Never touch its tables (`profiles`, `skills`, `events`, `teams`…) or its functions (`is_faculty`, `shares_team_with`…). Its advisor warnings are not ours |

### Missing from the repo

Two files that other documents point at do not exist here. They were almost certainly chat
attachments and did not survive the session:

- `IVBPHASE7FACEPROMPT.md` — §11 held the Phase 7 acceptance tests
- `ivb-smart-attendance.prompt.json` — CLAUDE.md calls this "the full specification"

Nothing depends on them at runtime. The acceptance tests were therefore **written fresh
from CLAUDE.md** rather than left undone — see `tests/acceptance.test.ts`, which says so at
the top. If `IVBPHASE7FACEPROMPT.md` ever turns up, diff §11 against that file; the one
case known to be missing is the face-identity test, which is present but skipped.

### The 360px claim was wrong for staff

The phase table used to say 360px was done. Measured at 360px, `/admin/*` and `/faculty/*`
gave the page **104 pixels**: `SideNav` was a fixed 256px column with no responsive
behaviour, and twenty elements per screen were clipped rather than scrolled. Students never
saw it — their shell was built mobile-first from the start, with a top bar and a bottom nav.
Staff got the desktop one and nobody had opened it on a phone.

Fixed: below `lg` the sidebar is an off-canvas drawer behind a menu button, with a backdrop,
Escape to close, and closing on navigation. From `lg` up it is the same static column it
always was — verified unchanged at 1280px. `main` went from 104px to the full 360.

Two smaller things the same pass found, both in the STUDENT shell: the third bottom-nav item
was clipped by 7px because every item demanded `px-lg`, and sign-out was a 36px tap target.
Items now share the width with `flex-1`; sign-out is 44px.

**`/admin/reports` looks like it overflows and does not** — the register table is 721px wide
inside a container with `overflow-x: auto`. That is the right pattern for a wide table, and
the page itself never scrolls sideways.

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
- **`create or replace function` does not replace a function whose ARGUMENT LIST you
  changed** — it defines a second one. Migration 33 added `p_metadata` to
  `ivb_record_face_check` believing it was replacing it, and left two overloads that both
  answered a nine-argument call: `function ... is not unique`. Migration 35 drops the old
  one. After any signature change, check:
  `select proname, count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname='public' and proname like 'ivb_%' group by 1 having count(*) > 1;`
- **Applying a migration through the MCP does not put it in the repo.** Run
  `npm run migrations:dump` and regenerate types, every time. Migrations 28–33 sat only
  inside Supabase for a day; `supabase/migrations/` and `database.types.ts` both knew
  nothing about `student_devices`.
- **`npm run seed` clears every student's device binding** (dev only, and it deletes rather
  than retires — the opposite of what production does). Without that, the demo accounts
  meet the next person with "ask staff to approve this device".
- **Do not run `npm run test` straight after `npm run e2e`.** Both hit the same live
  Supabase project and the SQL suites time out under the contention — a chained run gave 11
  failures that all passed on their own moments later. Run them separately.
- **The constant-time login check is timing-based, and flaky on a loaded machine.** It
  compares medians against a 40% budget; under load both inflate and diverge past it (seen:
  2511ms vs 1043ms, then 813ms vs 730ms on a re-run). Re-run once before believing it.
- **CSS transitions do not advance in the agent Browser pane while it is hidden.** Every
  measurement of an animating element returns its START value, indefinitely. This cost real
  time in the Phase 8 pass: a drawer that worked was measured as broken three times, and a
  wrong diagnosis (Tailwind v4 `--tw-translate-x` staleness) got written and then withdrawn.
  To measure an animated element here, set `style.transition = "none"` first.
- **`next build` fails with `EPERM ... unlink '.next/server/app/...'`** when a dev server
  has been running, because the folder sits in OneDrive and stays locked after the process
  goes. `rm -rf .next` and build again. Stop the preview server before building.
- **The enrolment screen used to change the secret under you.** `/api/auth/2fa/enrol` is
  called on every load of that screen, and it minted a NEW secret each time. Scan the QR,
  refresh the page, and the server had silently replaced the secret your authenticator was
  generating codes for — so every correct code came back "That code is not valid", with the
  cause invisible from both ends. It now RESUMES a pending enrolment and returns the same
  secret. Two e2e checks guard it. If anyone reports rejected-but-correct OTPs again, check
  `totp_enrolled_at is null and totp_secret_encrypted is not null` first — that pattern is
  the fingerprint of a half-finished enrolment.
- **`restoreAdmin2fa` is faithful, which cuts both ways.** It puts back exactly what was
  there when the run started. If the admin row is ever left holding a secret from an old
  harness run, every later run restores that same useless secret and the account stays
  unenrollable. `npm run admin:2fa-reset` is the cure; the symptom is "already enrolled"
  with an authenticator nobody has.
- **`npm run e2e` runs against the SAME database production points at.** It borrows and
  restores the admin's 2FA now, and cleans up its lectures and device bindings, but a test
  run and a real sign-in still share one set of credentials. A separate Supabase project
  for dev is the real fix and has not been done.
- **The dev server is started from `.claude/launch.json`**, not by hand. `next dev` binds
  0.0.0.0, so a phone on the same Wi-Fi can reach it — handy for testing the device screen
  on a real handset, and worth remembering when an unexplained rebind request shows up
  with an Android user-agent.
- **`vercel env add` hides what you paste.** A failed paste stores an empty value silently.
  Always verify with `vercel env pull` afterwards.

---

## Verify everything still works

```bash
npm run check:key      # is the database key valid?
npm run test           # 77 passing + 1 skipped, across 7 files
npm run build && npm run check:bundle
npm run e2e            # 103 checks against localhost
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
select * from ivb_test_device_login_gate();     -- device AND phone-only refusals: recorded, never counted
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

The admin's 2FA is **not** seeded — an authenticator is paired by a human, once. `npm run
seed` does not touch it and `npm run e2e` now restores it. To clear a broken pairing, use
`npm run admin:2fa-reset`.

Re-seed with `npm run seed`. Add `-- --live` to shift the lecture so it is running now.

---

## Where the secrets are

- `.env.local` — local dev. Gitignored. Holds the Supabase key, hash pepper, TOTP key, and
  the Face++ key and secret
- **Vercel production** — same values minus the Face++ ones, which are **not yet set there**.
  Add them before face verification can work on the live site
- `IVB_FACE_PROVIDER` is `none` in both. Set it to `facepp` **only once the camera screen
  exists**, or students will be blocked from lectures requiring face with no way to register
