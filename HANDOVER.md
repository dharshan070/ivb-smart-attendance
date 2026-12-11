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
- **Everything through `2973112` is deployed.** The slow-site fix (functions moved from
  Virginia to Mumbai, next to the database) is live; TTFB went from 0.66-12s to 0.27-1.2s.
- **Task 8 — the acceptance tests.** `tests/acceptance.test.ts`. Written from CLAUDE.md,
  because the document that was supposed to define them is not in this repo.
- **Phase 8 — the mobile pass.** The staff shell was unusable on a phone. See below.
- **The admin 2FA "invalid OTP" report is diagnosed and fixed.** See *Two-factor
  authentication* below — the TOTP maths was never wrong, and `npm run e2e` was the thing
  breaking authenticators.

**NATIVE BACKGROUND ATTENDANCE IS BUILT AND UNTESTED ON HARDWARE.** The STOP condition is
resolved and the Android shell exists. Read [ANDROID.md](ANDROID.md) before touching any of
it, and read the section directly below for what was decided and what is still owed.

**Phase 7 has nothing buildable left in it.** Read *Production status* further down
before anything else — the Face++ provider is now switched ON in production, which changes
what the DPDP question means from a decision to be made into a decision already taken.

⚠️ **Only run ONE agent session against this folder.** Two sessions collided on
2026-08-26 and corrupted `.env.local` — a comment lost its `#` and the Face++ keys were
duplicated. It has been repaired, but the lesson stands.

🔑 **Both the Supabase secret key and the Face++ credentials have appeared in chat
transcripts.** The `sb_secret_` key is individually revocable on the API Keys page without
touching campusforge — rotate it, update `.env.local` and Vercel, delete the old one. The
legacy `service_role` JWT from earlier is also still valid and still unrevoked; see the
"still owed" list below.

---

## ▶ Native background attendance — built 2026-08-29, NOT yet tested on a phone

**The STOP condition is resolved: Nativine CANNOT support this.** Its entire authoring model
is configuration toggles plus a JavaScript SDK you add to your own website. Its 140-article
documentation contains nothing about Kotlin, Swift, Android Studio, Xcode, Gradle, the
manifest, or source export; its MCP surface is JSON config in, signed binary out; and "native
hybrid code injection" turns out to be injecting CSS and JS into the WebView. Its only
background feature is a plugin (forbidden by the brief) built on WorkManager with a
**15-minute minimum interval** — off by a factor of thirty from a 30-second heartbeat.

**Capacitor was approved and the Android shell is built.** See [ANDROID.md](ANDROID.md) for
how to build, install and test it.

### What exists now

- `capacitor.config.ts` — points at the deployed origin. The web app is **not** bundled and
  **not** modified; the shell is a viewer of the live site.
- `android/` — a real Gradle project, Kotlin, committed. `AttendanceHeartbeatService` (a
  foreground service, `specialUse` on Android 14+, partial wake lock, 30s beat),
  `AttendancePlugin` (three methods), `HeartbeatClient`, `SessionStore`, `Notifications`.
- `src/lib/native/bridge.ts` — inert in a browser, gated on the shell's injected
  `window.Capacitor` **before** any import, so web visitors never download Capacitor at all.
- `scripts/check-apk.ts` — `npm run check:apk`. Proven in both directions: it PASSES a clean
  archive and FAILS one with a planted secret.
- `tests/native-bridge.test.ts` — 29 tests. Several read the Kotlin and the manifest as text,
  because "no boot receiver" and "no queued beats" are proved by the ABSENCE of code, and
  absence is what a running test cannot observe.

### Three findings from reading the engine that shaped all of it

1. **Replay and duplicate beats were already harmless.** The body carries only `lecture_id`;
   duration comes from Postgres's `now()`; and `ivb_heartbeat` returns `throttled: true`
   without writing for beats under 15s apart. The native service and a foreground WebView
   beating together is safe by construction. No nonce and no new endpoint were needed.
2. **The face chain already exempts steady-state beats** — `faceModule.isRequired` is false
   when `occasion === "HEARTBEAT"`. This is the fact that makes the feature possible at all.
3. ⚠️ **The sweeper sets a ceiling.** It closes any interval stale beyond the 90s grace, so a
   gap of roughly **90–150 seconds or more** turns the next beat into a `RESUME`, which on a
   face-required lecture fails with `FACE_CHECK_REQUIRED`. The service stops and notifies.
   Correct — identity must be re-established — but it bounds what "reliable" can mean.

### Device binding was NOT weakened

The native id goes through the same `deviceFingerprint` pepper-and-hash and the same
`ivb_check_student_device` comparison as the browser id. **Zero server-side change.**
`browserDeviceId()` is untouched; `resolveDeviceId()` was added beside it.

⚠️ **Every student's first sign-in inside the app will be refused** and will raise one staff
approval, because the WebView is a different storage profile from Chrome. That is the binding
rule working. Sixty students installing on one morning is sixty approvals — plan the rollout.

### Still owed

- **The APK has never been built.** The machine it was written on has no JDK and no Android
  SDK. `npm run android:debug` needs Android Studio installed first.
- **Nothing has run on a phone.** The fifteen-scenario procedure in ANDROID.md is the gate.
  Do not call this feature working until it has passed on a real handset with the screen
  locked, and ideally on an aggressive-OEM handset too.
- **iOS is not built**, deliberately. There is no foreground-service equivalent and no honest
  way to hold a continuous locked-screen heartbeat. The fairness consequence — iPhone students
  earning less for identical attendance — is a policy question, not an engineering one.

### What was asked for, in full

Real-world behaviour, not a demo. Specifically **not** a fake background timer, and **not** a
WebView JavaScript timer dressed up as a background service.

- Implement attendance background execution in the **native Android/iOS layer**, and
  **without using a Nativine background plugin**.
- **First inspect whether Nativine permits custom native Android and iOS code. If it does
  not, STOP and say so rather than pretending the requirement can be met.**
- Android: the correct native mechanism for reliable locked-screen attendance, including a
  Foreground Service if required.
- iOS: only Apple-supported background execution. Do not claim a continuous heartbeat is
  guaranteed if iOS does not permit one.
- The server stays authoritative for attendance.

**Android — required behaviour.** Valid session starts → face verification passes → native
service starts → phone locks → heartbeat continues natively → server validates every
heartbeat → network loss creates no fake attendance → reconciliation on reconnect →
punch-out stops the service → lecture expiry stops it → invalid/expired session stops it →
if Android kills the service the server must NOT assume attendance continued → reopening
the app reconciles with real server state → **device reboot must not auto-restart an old
attendance session.**

**Android — security.** No service-role key in the APK. No Face++ credentials in the APK.
No client-controlled duration. No client timestamp used as proof. No bypass of device
binding. No bypass of face verification. No attendance without a valid server-side session.

**iOS.** Determine the strongest Apple-supported mechanism, document its limits honestly,
build no fake continuous timer. If a locked-screen heartbeat is impossible, use best-effort
background reconciliation and make the server enforce the limit safely.

**Web.** The browser version keeps working unchanged, Screen Wake Lock stays for browser
sessions, native background activates only inside the native app. **Do not break the web.**

**Bridge.** Secure, minimal: the native layer receives only what it needs to manage the
current authenticated attendance session, and never a server secret.

**Server.** Keep calculations server-authoritative. Keep `last_heartbeat_at` and the
existing grace/session rules. A heartbeat must prove a currently valid authenticated
session exists. Never accept an arbitrary client timestamp to manufacture duration.

**Fifteen real-world failure tests** — screen lock, unlock, backgrounding, internet loss,
internet restore, service termination, app force-close, lecture expiry, punch-out, session
expiry, device reboot, duplicate heartbeat, replay of an old heartbeat, invalid auth, and
submission after the session is no longer valid. **Passing unit tests does not mean done.**
A real-device test plan is required for a physical Android phone and a physical iPhone.

Deliver a **technical plan first**, after inspecting the project and Nativine's current
documentation. Do NOT deploy. Do NOT touch production environment variables. Do NOT modify
real student or admin accounts.

### What I checked before running out of room

> **Superseded, kept as the record.** Everything below was written before the Nativine
> question was settled. It has since been answered — Nativine cannot do it, Capacitor was
> approved, and the shell is built. Read it for the reasoning, not for what to do next.

**Nativine is real, and it is a hosted website-to-app wrapper** — <https://nativine.com/>.
You give it a URL and it produces an APK/AAB/IPA. Its marketing describes 110+ native SDK
plugins, a large JavaScript-to-native bridge, and "native hybrid code injection".

⚠️ **This is exactly where the STOP condition bites, so resolve it FIRST.** The task forbids
using a Nativine background plugin, and asks for custom native background execution. A
Foreground Service is custom Kotlin: a service class, a persistent notification, a
`START_STICKY` policy, a boot receiver that deliberately does nothing, WorkManager for
reconciliation. So the question to answer from Nativine's own documentation, before writing
anything:

1. Can you export or edit the generated Android/iOS project, or add your own Kotlin/Swift
   source files and a `AndroidManifest.xml` service declaration?
2. If not — is there any custom-native escape hatch that is not a "background plugin"?
3. If neither, **the requirement cannot be met on Nativine.** Say so plainly and put the
   alternatives in front of the user: Capacitor (custom native plugins are first-class and
   the web app is unchanged), or a thin purpose-built native shell. Do not substitute a
   plugin and call it native code.

**The server side already satisfies several of the requirements.** Worth knowing before
designing anything, because it removes work:

- **"If Android kills the service, the server must not assume attendance continued" is
  ALREADY TRUE.** Rule 3: `effective_interval_end = COALESCE(end_time, last_heartbeat_at)`.
  The server only ever credits up to the last confirmed heartbeat, so a killed service
  simply stops earning. Nothing new is needed for that — do not "fix" it.
- The sweeper (`ivb_sweep_stale_intervals`, pg_cron, every minute) closes stale intervals
  for clean state, not for correctness.
- `ivb_heartbeat` is PL/pgSQL, one transaction, and uses Postgres's clock. A client clock is
  accepted for AUDIT ONLY and records a `CLOCK_SKEW` event — "no client timestamp as proof"
  is already how it works.
- Heartbeat period **30s**, grace window **90s**, `POST /api/attendance/heartbeat`.
- Auth is an httpOnly, opaque session cookie resolved by `ivb_resolve_session` on every
  request. Device binding (`ivb_check_student_device`) and face validity
  (`ivb_face_check_valid`) are already enforced server-side.

So the bridge problem is narrower than it looks: **the native layer needs to make an
authenticated heartbeat, which means it needs the session cookie and nothing else.** Design
that carefully — and note `npm run check:bundle` guards the *web* bundle only. An APK is a
different artifact and needs its own secret scan.

**iOS, honestly.** There is no Foreground Service equivalent. `BGAppRefreshTask` and
`BGProcessingTask` are opportunistic, OS-scheduled, and measured in minutes to hours. Silent
push is rate-limited and not guaranteed. Using the audio or location background modes purely
to keep a timer alive is an App Store rejection risk and would be a fake background service
by another name. **The likely honest conclusion is that a continuous locked-screen heartbeat
is not possible on iOS**, and the deliverable there is best-effort reconciliation plus a
server that already fails safe. If so, say it — and flag the fairness consequence, because
iPhone students would earn less attendance than Android students for the same attendance.

**Do not lose sight of the alternative.** `IT-REQUIREMENTS.md` still says the true thing:
Wi-Fi controller presence is *"the only thing that can make attendance survive a locked
phone"* — and unlike a native app it works on both platforms, needs nothing installed, and
is unaffected by the OS killing anything. It is blocked on one question to College IT that
has been outstanding for the whole project. A native Android service is a real improvement
for Android users; the Wi-Fi route is the actual solution. Ideally pursue both.

**What the web app already does on lock, so it is not rebuilt:** Screen Wake Lock is
requested in `LiveSession.tsx` and re-acquired on visibility change, and
`KeepScreenOpenNotice` tells students plainly that a locked phone stops earning time. Time
already earned is never lost — locking costs at most the 90-second grace window.

---

## Production status — 2026-08-28

**The current build is live at https://ivb-smart-attendance.vercel.app.**

Verified from here by request: `/login/device` returns **200** and renders the device screen.
That route is public only in this build — before the deploy it returned 307 — so the whole
of Phase 7 and Phase 8 is genuinely on production, not just committed.

**Face++ is switched ON in production.** `IVB_FACE_PROVIDER=facepp`, with
`IVB_FACEPP_API_KEY` and `IVB_FACEPP_API_SECRET` set in Vercel.

> Recorded as **reported by whoever deployed**, not independently verified from here:
> confirming the provider is live needs a signed-in session, and the instruction was not to
> touch accounts. **The first successful face registration is the proof.** If it fails, run
> `IVB_FACE_PROVIDER=facepp npm run check:face` locally — that distinguishes "the vendor
> refused us" from "we never reached the vendor", which look identical from the outside.

### Completed and deployed

Everything below is on production and covered by tests that would break if it regressed.

- Phases 0–6 — identity, capabilities, the attendance engine, faculty control, admin
  screens, network verification.
- **Device binding** — one account, one device. The login gate, the student
  "device not recognised" screen, and the staff approval queue at `/admin/devices`.
- **Admin settings** at `/admin/settings` — the re-login policy and the phone-only switch,
  both enforced, both changeable without a deploy.
- **Phone-only sign-in** — enforced at `/api/auth/login` and `/api/auth/set-secret`.
- **Face verification, end to end in code** — consent, registration with camera capture,
  the check at punch-in / resume / punch-out, and the chain that gates on it.
- **Faculty can require a face check** when creating a lecture.
- **The mobile pass** — the staff shell was giving the page 104px at 360px; it is now a
  drawer below `lg` and the same column above it.
- **The 2FA enrolment fix** — the endpoint no longer replaces the secret behind a QR that
  has already been scanned.

### Built, but never exercised for real

None of this is broken as far as anyone knows. It has simply never been run against a real
face, a real camera, or a real class, and nobody should claim it works until it has been.

- **A real face has never been registered or matched.** The provider was `none` for every
  test written so far. `tests/acceptance.test.ts` carries the case this matters most for —
  *punch-in with a different person's face fails* — as an explicitly SKIPPED test with
  instructions to run it. **Run it now that a provider is connected.** It cannot be faked:
  a stub returning "no match" asserts the stub, and one returning "match" would be the most
  dangerous file in this repository.
- **The camera component has never been opened in a browser with a provider connected.**
  It typechecks, builds, and its geometry has 7 unit tests, but `getUserMedia`, the
  two-frame capture, and the file fallback have not been driven by a human with a camera.
- **The mobile drawer's animation** was verified by state, not by eye — CSS transitions do
  not advance in the agent browser pane. Open a staff screen on a real phone and watch it.
- **Face++ under load.** The free tier is 3 requests/second *shared globally*. One person
  demonstrating is fine. A class of sixty punching in at 10:00 is not, and will surface as
  `PROVIDER_BUSY` — which the product correctly reports as "the service is busy", never as
  "your face did not match".
- **The match threshold of 80 is a guess**, labelled as one. `ivb_face_calibration` exists
  to turn it into a real number, and needs a few hundred genuine checks first.

### Security, privacy and compliance — open

- 🚨 **Face registration is FAILING in production right now.** Every attempt records
  `NOT_CONFIGURED` against provider `facepp`, which means the adapter has no usable
  credentials. `IVB_FACEPP_API_KEY` and `IVB_FACEPP_API_SECRET` both EXIST in Vercel, and
  the deployment is reading the new `IVB_FACE_PROVIDER`, so the values themselves are empty
  or wrong — the `vercel env add` paste gotcha below. **Fix: `vercel env pull` to see what is
  actually stored, re-add whichever is wrong, redeploy.** The same local credentials pass
  `IVB_FACE_PROVIDER=facepp npm run check:face`, so the keys in `.env.local` are good.
- ⚠️ **DPDP is no longer hypothetical.** With `IVB_FACE_PROVIDER=facepp` live, every face
  registered or checked is sent to Megvii's servers, outside India. `face_templates.embedding`
  holds a pointer, not an embedding — the biometric itself lives with the vendor. This was
  raised across several sessions as a question to answer *before* switching the provider on.
  It is now on. **Someone at the college needs to accept this in writing, or the provider
  needs turning back off** (`IVB_FACE_PROVIDER=none`, one env change and a redeploy).
  Demonstrating with your own face is one thing; enrolling students is another.
- ⚠️ **The legacy Supabase `service_role` JWT is still valid and still unrevoked.** It was
  pasted into a chat. It reads and writes every table. The app no longer uses it, which does
  not matter — it still works. Revoking needs "Disable JWT-based API keys", which also kills
  the `anon` key campusforge probably uses, so check that project first.
- ⚠️ **The admin password is in this file, and this file is committed.**
  `Chalkboard-Ledger-2026` is published in the repository. It is a seeded demo credential
  and safe only while 2FA stands in front of it. Change it before real staff use the system,
  and do not weaken 2FA while it is still written down here.
- **No retention rule exists.** Nothing expires `face_verification_checks`, and nothing
  deactivates a template when a student leaves. For biometric data that is a compliance gap,
  not a tidiness one.
- **The harness signs in as 21CS019, not 21CS002.** Device binding allows one active device
  per student, so the e2e run and a human demonstrating were taking the demo account off
  each other — a phone bound at 07:50 revoked the harness device and the suite crashed. The
  harness now uses a reserved student and clears its binding at the start of each run.
  **Do not demonstrate with 21CS019, and do not move the tests back onto 21CS002.**
- **Production and development share one database.** `npm run e2e` runs against the same
  Supabase project production points at. It borrows and restores the admin's 2FA enrolment
  rather than destroying it, but a separate dev project is the real fix.

### Scheduling, manual marks and housekeeping (migrations 38-43)

- **Lectures start themselves.** `ivb_start_due_lectures()`, pg_cron every minute, moves
  SCHEDULED to ACTIVE once `start_at` passes and keeps the status in step with lunch.
  **Status only** — it changes no attendance number, which is what makes it safe unattended.
  It deliberately does NOT auto-stop: stopping moves `effective_end` and SHRINKS the
  denominator, so it stays a human decision.
- **Students see what is coming.** `ivb_upcoming_lectures()` and a "Coming up" list on the
  student home: when it starts, how long they must stay, and whether it needs a face check
  or the college network. Read-only — seeing a lecture is not joining one.
- **Faculty can mark by hand, ALONGSIDE the measurement.** `attendance_overrides` plus
  `ivb_override_attendance()`, surfaced as a "Marked" column and a Mark button in the
  lecture console. Present / half day / absent, **reason required**, owner-only.

  The measured `verified_seconds`, percentage and result are **never modified**. Both are
  shown, so a register can always say a mark was *given* rather than earned. A change of
  mind is a NEW ROW (rule 10) and the count of revisions is displayed.

  ⚠️ **Reports still use the measured result only.** How a HALF_DAY should weigh in a
  percentage is a policy question — half the countable total? half a lecture? — and nobody
  has answered it. Until they do, marks are visible in the console and absent from
  `ivb_attendance_report`.
- **Weekly prune** — `ivb_prune_operational_rows()`, Sundays 03:20 UTC. Deletes dead
  `app_sessions` and `login_attempts` older than a day, and **nothing else**.

  The request was to purge audit logs and lectures too, "to make the server free". The
  numbers did not support it: the whole database was **1.3 MB**, of which `audit_logs` was
  **240 kB**, against a 500 MB tier. Deleting the record that answers an attendance dispute
  to reclaim a quarter of a megabyte is a bad trade in any month, and rule 10 makes that
  record append-oriented. A test asserts a 400-day-old audit row survives the prune.

### Development still to do

- **Wi-Fi presence integration** — 1–3 days, or impossible, depending on College IT's answer
  in [IT-REQUIREMENTS.md](IT-REQUIREMENTS.md). If the campus uses a shared Wi-Fi password it
  cannot be built at all, and attendance will always need the app kept open.
- **Retention** — expire face check rows, deactivate templates when a student leaves.
- **Threshold calibration** — after a few hundred real checks, via `ivb_face_calibration`.
- **The skipped acceptance test** — now runnable, and the single most valuable thing left.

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
| 7 — face verification + device binding | ✅ Built, tested, **deployed, and switched ON** — see Production status |
| 8 — final hardening, mobile checks | ✅ Rate limits ✅, secret scan ✅, 360px ✅, deployed 2026-08-28 |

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

  ⚠️ **Still not verified in a browser, and now reachable.** A provider is connected in
  production, so this UI can finally be opened — nobody has done it yet. What IS verified:
  it typechecks,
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
| **⚠️ Face++ stores biometrics on Megvii's servers in China — and is now SWITCHED ON in production** | `face_templates.embedding` holds a *pointer*, not an embedding; the biometric lives with the vendor, outside India. Under the DPDP Act this is a legal question, and it was flagged repeatedly as one to answer **before** enabling the provider. The provider was enabled on 2026-08-28 with the question still unanswered. That is a decision someone has now taken by action; it needs accepting in writing or reversing (`IVB_FACE_PROVIDER=none`). Demonstrating with your own face is not the same as enrolling students |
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

1. **The DPDP question — now overdue rather than pending.** The provider was switched on in
   production on 2026-08-28 without it being answered. Either get it accepted in writing or
   set `IVB_FACE_PROVIDER=none`.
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
- **`max-w-sm` and friends mean 8px in this design system, not 24rem.** `globals.css`
  defines `--spacing-sm: 8px` and Tailwind v4 resolves `max-w-*` against that scale, so
  `max-w-sm` is `max-width: 8px`. It had collapsed the empty state to ONE CHARACTER PER
  LINE on a phone, squashed the line that tells a student why counting stopped, and left
  the admin student search box 8px wide — with nothing in the class name hinting at it.
  Use `max-w-[46ch]` for prose or an explicit length. A test in `tests/acceptance.test.ts`
  refuses `max-w-xs|sm|md|lg|xl` anywhere in `src`.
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
npm run check:face     # does the face provider answer? (set IVB_FACE_PROVIDER first)
npm run test           # 85 passing + 1 skipped, across 8 files
npm run build && npm run check:bundle
npm run e2e            # 103 checks against localhost
```

⚠️ **Do not point `npm run e2e` at production now that it is live and in use.** It borrows
the admin's 2FA enrolment, writes login attempts, and creates and deletes lectures. That
was tolerable against a site nobody used. It is not tolerable against one people are
signing in to. Run it against localhost.

```bash
# Only against a site nobody is using:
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
select * from ivb_test_scheduling_and_overrides(); -- auto-start, manual marks, and a prune that spares the audit log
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
- **Vercel production** — the same values, **including the Face++ key and secret**, set on
  2026-08-28
- `IVB_FACE_PROVIDER` is **`facepp` in production** and `none` in `.env.local` unless you
  set it for a run. The old warning here — do not switch it on before the camera screen
  exists — has been satisfied: the camera screen exists, and registration works through it.
  What switching it on did NOT satisfy is the DPDP question; see Production status
