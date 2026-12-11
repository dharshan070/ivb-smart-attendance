# IVB Smart Attendance — Technical Audit

**Audit date:** 2026-12-06 (Asia/Kolkata)  
**Scope:** Read-only source, Git, Supabase, and Vercel review. No application source, database schema, account, or production setting was changed.  
**Evidence labels:** **Verified** means directly inspected in the workspace or connected service. **Reported** means a project handover records it but it was not independently rechecked. **Unverified** means available evidence is insufficient.

## 1. Executive summary

This is an existing, substantial attendance system, not a starter scaffold. It has a Next.js server-rendered web application, custom session authentication, role/capability checks, a Postgres attendance engine, 43 IVB SQL migrations, 35 API route files, student/faculty/admin screens, facial verification adapters, and an Android Capacitor shell with a native foreground heartbeat service.

The attendance model is coherent: Postgres owns time calculations and attendance transitions; a student earns time only up to the last server-confirmed heartbeat. Session and device checks are server-side. The application schema uses forced RLS with no policies and denies browser roles direct table access by design.

The current release is **not ready for an unrestricted student rollout**. The Vercel production deployment is READY, but SSO protection is enabled on the registered Vercel aliases and there is no custom domain in the project metadata. The local app points to a Supabase project named `campusforge`, which contains both IVB attendance data and another application’s events/team schema and policies. The repository handover also records serious credential exposure, unresolved Face++ behavior/privacy, missing biometric retention, and untested real-device behavior. The latest deployment was made by CLI, not from a connected repository, and dates to 2026-08-28.

### Highest-priority findings

| Severity | Finding | Evidence and impact |
| --- | --- | --- |
| **Critical** | Credential exposure is recorded in the project handover. | `HANDOVER.md` says a legacy Supabase `service_role` credential was pasted into a chat and remains valid, and says a demo administrator credential is present in committed documentation. I did not inspect or reproduce either value and did not independently validate their current validity. Treat both as compromised until checked and rotated through an approved maintenance window. |
| **High** | Production web aliases are protected by SSO. | Connected Vercel project metadata reports SSO protection enabled for all non-custom domains; the project lists only `*.vercel.app` aliases. A READY deployment therefore does not establish public reachability. |
| **High** | The production database is shared with another application. | The configured project is `campusforge` in Mumbai. It contains 20 IVB tables and 9 other public application tables, including profile, skills, event, and team data. This increases blast radius and creates schema/policy/migration coupling. |
| **High** | Facial verification is not production-proven and has privacy/security limitations. | `HANDOVER.md` reports Face++ selected in production but registration failing with `NOT_CONFIGURED`; live credentials and successful registration were not verified. The Face++ adapter stores a vendor pointer, sends biometric data to the vendor, uses a two-frame difference check that is not certified anti-spoofing, and has no retention policy for check records. |
| **High** | Android background attendance is implemented but not proven on a physical device. | Kotlin foreground-service and heartbeat code exist, but `HANDOVER.md` and `ANDROID.md` describe the real-device scenarios as still owed. No APK build or handset test was run during this audit. |
| **Medium** | IVB `attendance_overrides` has excess SQL SELECT grants. | Live metadata shows forced RLS and zero policies, but `anon` and `authenticated` still have table SELECT privileges. RLS currently blocks access without a policy, so this is not evidence of a direct read bypass; it is a least-privilege drift to correct. |
| **Medium** | No supported, reproducible production build was established here. | `npm run typecheck` passes. `npm run build` fails while Next.js attempts to fetch Geist, Geist Mono, and Inter from Google Fonts; this audit environment could not reach `fonts.googleapis.com`. This is an environment/network failure, not evidence of a source compilation defect. |

## 2. Technology stack

- **Web:** Next.js 16.3.2 App Router, React 19.2.8, TypeScript 5, Tailwind CSS 4.
- **Server/API:** Next.js Node runtime routes and `src/proxy.ts`; Zod 4 validation; `server-only` boundaries.
- **Database:** Supabase Postgres 17.6, Supabase JS 2.112.3, SQL/PL/pgSQL functions, `pg_cron`; database region `ap-south-1` (Mumbai).
- **Authentication/security:** Custom opaque 256-bit session token in an HttpOnly cookie; Scrypt PIN/password hashes; HMAC-SHA256 peppered identifiers/IP/device fingerprints; AES-256-GCM encrypted TOTP secrets; capability-based authorization.
- **Biometrics:** Face++ adapter and AWS Rekognition adapter behind a provider registry. Local `.env.local` selects `none`; production provider selection is reported as Face++ in the handover, not independently read from Vercel.
- **Mobile:** Capacitor 8 Android shell, custom Kotlin plugin and foreground service, Gradle wrapper. The shell loads the hosted app URL rather than bundling a static Next.js export.
- **Tests/tooling:** Vitest 4, TypeScript, ESLint 9, `tsx`; scripts for E2E walkthrough, migration dump, secret/bundle checks, Face provider checks, APK checks, seeding, and admin 2FA recovery.
- **Hosting:** Vercel project `ivb-smart-attendance`, Next.js framework, Node 24.x, deployment region `bom1` (Mumbai).

## 3. Architecture

```mermaid
flowchart LR
  Browser[Student / faculty / admin browser]
  Android[Capacitor Android WebView]
  Proxy[Next.js proxy and server pages]
  API[35 Next.js API route files]
  Auth[Custom session and capability guards]
  Verify[Verification chain: session, network, face]
  SQL[Supabase Postgres functions and tables]
  Face[Face++ or AWS Rekognition]
  Native[Kotlin foreground heartbeat service]

  Browser --> Proxy
  Android --> Proxy
  Proxy --> Auth
  Auth --> SQL
  Browser --> API
  Android --> Native
  Native --> API
  API --> Auth
  API --> Verify
  Verify --> SQL
  Verify --> Face
  API --> SQL
```

The browser does not connect to Supabase directly. The server uses a server-only service-role client. Every request resolves its cookie token against Postgres and derives the role and capabilities afresh. Attendance mutations are implemented as SQL functions so database time and interval transitions remain authoritative. The Android service reads the WebView cookie jar and calls the same heartbeat/status endpoints; it does not carry a separate authorization token.

## 4. Folder structure and responsibilities

| Path | Responsibility |
| --- | --- |
| `src/app/login/` | Login, password/PIN setup, 2FA, device-recognition screens. |
| `src/app/student/` | Student dashboard, live session, profile/face consent, history. |
| `src/app/faculty/` | Faculty lecture list, creation, live register and controls. |
| `src/app/admin/` | Student/staff administration, device approvals, settings, networks, audit and reports. |
| `src/app/api/` | Auth, attendance, lecture, face, faculty and admin endpoints; 35 route files. |
| `src/lib/auth/` | Session lifecycle, identity parsing, password policy, TOTP, devices, capabilities and request context. |
| `src/lib/attendance/` | Verification-chain wiring and attendance helper logic. |
| `src/lib/verification/` | Session/network/face check chain and provider adapters. |
| `src/lib/supabase/` | Server-only Supabase client, typed database/RPC contracts. |
| `src/lib/native/` | Browser-safe Capacitor bridge. |
| `supabase/migrations/` | 43 IVB schema/function/test/scheduling migrations. |
| `android/` | Capacitor project, Android manifest, Kotlin plugin, heartbeat service, Gradle setup. |
| `native/webdir/` | Offline notice page required by Capacitor; not a copy of the Next app. |
| `tests/` | 9 Vitest files, including attendance engine, acceptance/security, auth, face, camera and native-bridge suites. |
| `scripts/` | Seed, E2E, migration export, credential/config diagnostics and artifact checks. |
| `design/` | Supplied Stitch design packs, mockup HTML and screenshots. |
| Root docs | Requirements, handover, deployment, Android instructions and network-presence proposal. |

The repository does **not** contain a `.github/workflows` CI configuration in the inspected file inventory. `ivb-smart-attendance.prompt.json` is referenced by README/HANDOVER but was not found in the project root inventory.

## 5. Database schema and relationships

### Connected project and migration state

- **Verified local URL ref:** `iaxceqbqdatjejmoxued`.
- **Verified Supabase project:** `campusforge`, `ap-south-1`, `ACTIVE_HEALTHY`, Postgres 17.6.
- **Verified live migrations:** the 43 `ivb_01`–`ivb_43` migrations are present, plus two earlier migrations named `campusforge_init` and `revoke_helper_execute_from_anon`.
- **Verified repository migrations:** 43 IVB SQL files; the two `campusforge` base migrations are not present in the local migration directory. The database therefore is not reproducible from this repository alone, and clean-environment reset/migration behavior needs review before use.
- **Observed public tables:** 29 total. Twenty are IVB tables; nine belong to the other application. Supabase reported row estimates/counts for tables; this audit did not query or expose student-level rows.

### IVB tables and purpose

| Tables | Key data and links |
| --- | --- |
| `students`, `faculty` | Student and staff principals. Admin is a `faculty.base_role`, not a separate principal type. |
| `auth_credentials` | Scrypt hashes, reset flag and encrypted TOTP secret. `principal_type`/`principal_id` is polymorphic. |
| `app_sessions`, `login_attempts` | Token hashes, expiry/revocation and keyed identifier/IP rate-limit history. |
| `capabilities`, `capability_grants` | Named permissions and faculty grants/revocations. |
| `guest_lectures` | Schedule, faculty owner, attendance threshold, optional network/face requirements and status. |
| `attendance_sessions`, `attendance_intervals` | One student's lecture attempt and verified time intervals; interval references attendance session. |
| `verification_events` | Per-session verification result/reason/audit event. |
| `allowed_networks` | Active campus CIDRs and creator. |
| `face_consents`, `face_templates`, `face_verification_checks` | Consent history, provider-side template reference and check ledger. Student FKs; checks can link a lecture. |
| `student_devices`, `device_rebind_requests` | Bound device fingerprint and staff approval queue. |
| `app_settings` | Small operational policy switches and updating staff member. |
| `attendance_overrides` | Faculty manual result plus reason and decision history metadata; references lecture, student and faculty. |
| `audit_logs` | Actor/action/entity and before/after records. |

```mermaid
erDiagram
  STUDENTS ||--o{ ATTENDANCE_SESSIONS : joins
  GUEST_LECTURES ||--o{ ATTENDANCE_SESSIONS : contains
  ATTENDANCE_SESSIONS ||--o{ ATTENDANCE_INTERVALS : accrues
  ATTENDANCE_SESSIONS ||--o{ VERIFICATION_EVENTS : records
  STUDENTS ||--o{ FACE_CONSENTS : grants
  STUDENTS ||--o{ FACE_TEMPLATES : owns
  STUDENTS ||--o{ FACE_VERIFICATION_CHECKS : checked
  STUDENTS ||--o{ STUDENT_DEVICES : binds
  STUDENTS ||--o{ DEVICE_REBIND_REQUESTS : requests
  FACULTY ||--o{ GUEST_LECTURES : teaches
  FACULTY ||--o{ CAPABILITY_GRANTS : receives
  FACULTY ||--o{ ATTENDANCE_OVERRIDES : decides
  GUEST_LECTURES ||--o{ ATTENDANCE_OVERRIDES : marked
  STUDENTS ||--o{ ATTENDANCE_OVERRIDES : marked_for
```

### Schema/security comparison

- **Verified:** All 20 IVB tables have RLS enabled and forced, zero RLS policies, and no `anon`/`authenticated` SELECT grants except `attendance_overrides`. This matches the intended server-only model for the core IVB schema.
- **Verified exception:** `attendance_overrides` has RLS forced and zero policies, but SELECT table privileges are granted to both browser roles. RLS currently denies rows; remove those grants to restore the stated deny-by-default invariant.
- **Verified shared-schema drift:** Other-app tables (`profiles`, `skills`, `student_skills`, `student_meta`, `events`, `event_participants`, `event_constraints`, `teams`, `team_members`) have RLS enabled but not forced, with permissive policies and SELECT grants for browser roles. Supabase’s advisor reports eight policy performance findings, multiple permissive policies, and three authenticated-executable SECURITY DEFINER functions in this other schema. These are not IVB routes, but the shared project couples their security posture and blast radius to IVB.
- **Verified data-shape match:** Live IVB table names and relationships match the main application model. The foreign keys cover student/faculty/lecture/session/device/face/override relationships. The shared `public` schema contains unrelated tables beyond the IVB generated types; `src/lib/database.types.ts` explicitly warns against accessing them.
- **Unverified:** Whether `pg_cron` jobs are currently active, whether all live function definitions exactly equal repository migrations, and whether production seed/demo principals remain enabled. No SQL mutation or database-record inspection was performed.

## 6. API endpoint index

All endpoints are Next.js route handlers and use the server-side session context; no Supabase client is imported in browser UI modules.

| Area | Endpoints |
| --- | --- |
| Auth | `POST /api/auth/login`, `/logout`, `/set-secret`, `/2fa/enrol`, `/2fa/verify`; `GET /api/auth/device-status` |
| Current principal | `GET /api/me` |
| Attendance | `POST /api/attendance/punch-in`, `/heartbeat`, `/punch-out`; `GET /api/attendance/status`, `/history` |
| Active lecture | `GET /api/lectures/active` |
| Face | `POST /api/face/session`, `/check`, `/register`; `GET` and `POST /api/face/consent` |
| Faculty lectures | `GET` and `POST /api/faculty/lectures`; `GET /api/faculty/lectures/[id]/live`, `/export`; `POST /start`, `/stop`; `GET` and `POST /override` |
| Admin students/staff | `GET` and `POST /api/admin/students`, `/staff`; `POST /students/[id]/reset-pin`, `/staff/[id]/reset-secret` |
| Admin access/settings | `GET /api/admin/staff-access`; `POST /staff-access/[facultyId]`; `GET` and `PATCH /settings`; `GET` and `POST /networks`; `PATCH /networks/[id]`; `GET /networks/whoami` |
| Admin device queue | `GET /api/admin/device-requests`; `POST /device-requests/[id]` |

## 7. Authentication and authorization

1. Login identifies a student by roll number or staff by email, then checks active status and a Scrypt PIN/password hash. The code performs a dummy Scrypt comparison for absent identities to reduce enumeration timing differences.
2. A random 256-bit opaque token is stored only as SHA-256 in the database and set in an HttpOnly, SameSite=Lax cookie; it carries no role claims. Session resolution happens against Postgres on every request.
3. The server checks student device binding, account status and policy. A staff account with 2FA uses a short-lived pending session; successful TOTP/recovery validation promotes it to a full session. TOTP secrets are encrypted with AES-256-GCM.
4. Faculty/admin authorization is resolved from current base role and capabilities in the database. API bodies do not choose the actor or their privileges.
5. Logout revokes the stored session and clears the cookie. App data access is performed only through the server-only service role.

**Reset/add users:** the code exposes admin operations to add/update a student/staff record and reset student PIN or staff secret; admin promotion is intentionally restricted to an existing admin/database setup procedure. Production provisioning/reset must use the documented, audited admin pathways. Do not use a seed script against production: project documentation labels it development-only, while the handover reports development and production currently share a database.

## 8. Feature completion matrix

| Feature | Status | Evidence / limitation |
| --- | --- | --- |
| Student/staff/admin dashboards | **Implemented** | Pages and role guards exist; current deployment accessibility is constrained by SSO. |
| Custom auth, hashed secrets, sessions, role/capabilities | **Implemented** | Source and SQL migrations inspected; no live credential flow was exercised. |
| Student device binding and staff rebind approval | **Implemented** | Tables, migration, admin queue and service checks exist; handover reports a prior 16/16 DB test result, not rerun here. |
| Punch-in/out and earned-time attendance | **Implemented** | PL/pgSQL engine, unique/open-interval controls, heartbeat endpoint, stale-interval sweeper and server-returned totals. |
| Session interruption/reconnection | **Implemented** | Server closes credit at last confirmed heartbeat; mobile code retries but queues no offline attendance. |
| Attendance percentage/threshold | **Implemented** | SQL countable-time formula subtracts lunch overlap; stored totals are returned by server. |
| Faculty live register, start/stop and override | **Implemented** | API and SQL migrations 14, 40–43; overrides are additive/auditable. |
| Wi-Fi/network verification | **Partially implemented** | Server checks request IP against active CIDRs; this proves network egress range only, not Wi-Fi association, person identity or room presence. Actual controller/RADIUS integration is explicitly awaiting IT requirements. |
| Face consent, registration and checks | **Partially implemented / production uncertain** | Complete code paths and two adapters exist. Handover reports production Face++ credentials unusable and registrations failing. Real user/camera testing is explicitly outstanding. |
| Face anti-spoofing | **Weak partial implementation for Face++** | Two-frame encoded-byte difference only; comments correctly state it does not defeat video replay and is not certified liveness. AWS Rekognition path has server-created liveness sessions, but the documented client widget dependency is missing. |
| Biometrics retention/departure deletion | **Not complete** | Handover says no expiry policy for check records and no automatic template deactivation on a student's departure. |
| Android/background attendance | **Implemented, unverified** | Foreground service, WebView cookie reuse and heartbeat client exist; physical Android test matrix not completed. No iOS implementation was found. |
| Build, E2E and automated checks | **Partially verified** | Typecheck passed. 9 Vitest suites and 114 `it(...)` declarations found by source scan; not run. Production build failed due unreachable Google Fonts. |
| Network-controller background presence | **Not implemented** | Architecture and IT request documents exist; adapter registry/agent/ingest endpoint are not present. |

## 9. Bugs, vulnerabilities and operational gaps

### Critical

1. **Recorded exposed credentials.** The handover says a legacy Supabase service-role credential was disclosed in a chat and remains valid. A service-role key bypasses table RLS and has broad data access. The handover also says a demo admin credential is embedded in versioned documentation. Treat as active compromise; audit Git history and all credential copies, rotate/revoke safely, and remove the demo credential from tracked history/docs. This audit did not rotate anything and does not repeat the values.
2. **Shared production/dev database.** The handover says E2E uses the same Supabase project as production. This creates a high risk of tests changing operational data or identity/device bindings. Create a separate development database and use isolated test identities before running DB-backed E2E tests.

### High

3. **Production SSO protection blocks the public aliases.** Vercel reports SSO enabled for all non-custom domains and lists only Vercel aliases. Connect an intended custom domain or deliberately adjust deployment protection after an access policy decision. Validate access without making a production setting change during the audit.
4. **Cross-application database tenancy.** IVB and `campusforge` data share a project/schema. Separate the database/project or explicitly document the owner, migration baseline, role boundaries, backup/restore model and incident scope. The other schema has browser grants/policies and Supabase linter warnings.
5. **Face++ state and privacy need a decision.** The handover reports Face++ as selected in production but unable to authenticate, despite production variable names existing. It also says biometrics leave India and that the institutional privacy decision is outstanding. The Vercel variable listing was inspected without decrypting values; provider selection and vendor reachability were not independently tested.
6. **No biometric retention schedule.** `face_verification_checks` and face templates need a documented retention/deletion rule, including student withdrawal and end-of-enrollment handling. Current code supports vendor deletion on consent withdrawal, but does not establish lifecycle-wide retention.
7. **Face++ liveness can be replayed.** The two-frame byte-difference heuristic accepts motion, not proof of a live person. Do not represent it as robust anti-spoof protection or rely on it alone to decide attendance.
8. **Android foreground service unproven.** Validate lock-screen operation, process death, cookie expiry, network loss, OS battery restrictions, user stop/sign-out and same-origin behavior on physical devices before rollout. The service cannot guarantee continuous operation across all OS/device policies.

### Medium

9. **Excess grants on `attendance_overrides`.** Remove `anon` and `authenticated` SELECT grants; maintain the no-policy/forced-RLS design.
10. **The live database is not fully bootstrappable from the repo.** Two pre-IVB migrations in Supabase are absent from the checked-in migration directory. Confirm how project initialization and `migrations:dump` work before attempting a clean rebuild or restore.
11. **Build depends on remote Google Fonts at compile time.** In this network-restricted environment `next build` failed fetching Geist, Geist Mono and Inter. A reliable CI/build environment needs access or fonts should be self-hosted. The current failure is not an application type error.
12. **Documentation/configuration drift.** README and deployment documentation describe AWS Rekognition as the selected adapter/default, while `HANDOVER.md` reports Face++ enabled in production; the local environment selects `none`. Keep the deployment runbook synchronized with actual non-secret environment settings.
13. **No GitHub remote/repository match.** `git remote -v` returned no remotes, the connected GitHub search returned no matching repository, and the Vercel deployment source is CLI with no Git source metadata. Current deployment cannot be traced automatically to a repository commit or CI run.
14. **No CI workflow found.** Typecheck, lint, tests and bundle/APK secret scans are package scripts, but no workflow configuration was found in the inspected project inventory.

### Low

15. **Small unused/maintenance question:** the repository includes large design exports and zip inputs as well as design HTML/screenshots. No dependency was established as unused from a static scan; use package/dependency analysis before removing anything.

## 10. Environment and configuration review

- `.env.local` exists and is gitignored. This audit read only variable names and the non-secret Supabase project reference/provider setting; secret values were not printed or added to this report.
- Local environment names include `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `IVB_HASH_PEPPER`, `IVB_TOTP_ENC_KEY`, `IVB_ENABLE_DEV_TOOLS`, and `IVB_FACE_PROVIDER`. Local face provider setting is `none`.
- Vercel production variable metadata includes Supabase URL/service-key names, hash/TOTP keys, provider setting, and Face++ API key/secret names. Values were not decrypted or inspected. Variable existence does not prove values are valid.
- `.env.example` prohibits secret values under `NEXT_PUBLIC_`; `src/lib/env.ts` enforces server-only configuration. `scripts/check:bundle` and `scripts/check:apk` provide artifact scans, but they were not run.
- `vercel.json` sets region `bom1`; project metadata reports Node `24.x`. Capacitor defaults to `https://ivb-smart-attendance.vercel.app` and rejects production builds pointed at plaintext HTTP.
- There is no `IVB_FACEPP_*` configuration in the inspected local env name list, consistent with local provider `none`; Vercel is the reported Face++ environment.

## 11. Git and development state

- Branch: `master`; HEAD `fe63f5d` (“Record the next task: native background attendance on a locked phone”), authored 2026-08-28.
- Only one local branch was listed; no remote was configured. Connected GitHub search did not find an IVB repository.
- The working tree is **not clean**. It has modifications to `.gitignore`, `.vercelignore`, `CLAUDE.md`, `HANDOVER.md`, `eslint.config.mjs`, `next.config.ts`, `package.json`/lockfile and login/session/device-ID files; it also has untracked Android/Capacitor source, native bridge, Android docs and a native-bridge test. These changes predate this audit; do not discard or overwrite them.
- The HEAD commit describes documentation work on the next native-background task. The current uncommitted delta adds the Android shell and connects native device ID and heartbeat behavior to the app. Vercel’s latest deployment is CLI-sourced and its timestamp is 2026-08-28, so it does not establish that the current uncommitted Android work is deployed.

## 12. Deployment status

- **Vercel project exists:** `ivb-smart-attendance`, framework Next.js, Node 24.x, region `bom1`.
- **Latest production deployment:** state `READY`; three recent deployment records were READY. The most recent was created 2026-08-28 and aliases include `ivb-smart-attendance.vercel.app`.
- **Access:** SSO protection is enabled for non-custom domains. The project metadata lists Vercel-hosted domains only, so public unauthenticated access is not established and likely explains the “not publicly accessible” report.
- **Source linkage:** deployment source is `cli`; no Git repository/commit is attached in the deployment response.
- **Production-to-database link:** local Supabase reference matches the connected healthy `campusforge` project; Vercel variable metadata contains the corresponding variable names but not readable values. Exact production URL/key alignment was not independently confirmed.
- **Current deploy health:** READY is verified from Vercel metadata. Runtime route health, login with a real account, API/database connectivity and Face++ success were not independently exercised. The handover reports the face registration endpoint currently fails.

## 13. Diagnostics and test coverage

| Check | Result |
| --- | --- |
| Static source/config/docs/Git review | Completed, read-only. |
| Live Supabase project/schema/migration/advisor metadata | Completed, read-only. No student-level rows queried. |
| Vercel project/deployment/domains/protection/environment-variable names | Completed. Secret values not decrypted. |
| Connected GitHub repository search | No IVB repository result. Local Git has no remote. |
| `npm run typecheck` | **Passed** (`tsc --noEmit`, exit 0). |
| `npm run build` | **Failed at remote font fetch** for Geist, Geist Mono and Inter because `fonts.googleapis.com` was unreachable. No conclusion that source compilation itself is broken. |
| Vitest suites / E2E / lint / bundle scan / APK build | **Not run.** Existing tests were inspected only; no tests were added or executed. |
| Real browser/physical-device attendance | Not tested in this audit. |

There are nine `.test.ts` files and 114 `it(...)` declarations by source scan. Handover records previous direct-Postgres checks and a skipped face identity acceptance case; those historical results are not represented as tests run during this audit.

## 14. Completion estimate

**Approximately 65% complete as a whole project**, counting production safety and the promised Wi-Fi-controller attendance behavior, not just screens or lines of code. This is a reasoned estimate, not an objective code metric:

- Core web app and admin/faculty/student workflows: **~90%** implemented.
- Database/auth/device controls: **~75%** implemented, but shared database, credential exposure, excess grant and no isolated test environment block a safe release.
- Facial verification: **~50%** implemented; provider path exists but current production success is disputed, Face++ privacy is unresolved, anti-spoofing is weak and retention/calibration/real-user validation remain.
- Android background attendance: **~40%** implemented; code exists but real-device matrix is not complete.
- Controller/RADIUS presence integration: **~10%**; architecture and requirements are documented but college IT has not supplied the deciding information and there is no agent/adapter/ingest path.
- Release operations and public access: **~50%**; there is a live READY deployment but no Git/CI traceability, SSO blocks aliases, and the build could not complete in this audit environment.

## 15. Prioritized recovery roadmap

1. **Contain credential exposure before further production use.** Review the committed history and project handover for secrets, revoke/rotate the legacy service-role credential and exposed demo administrator credential using the documented Supabase/Vercel maintenance procedure, and verify that current production uses only intended credentials. The handover warns that disabling legacy JWT keys may affect the other `campusforge` application; schedule this with that owner and test impact. No rotation was performed in this audit.
2. **Resolve public-access intent.** Decide whether the application should be publicly available on a custom domain or remain SSO-only. Align Vercel domain/protection configuration with that intent and test a real unauthenticated request in a later approved change window.
3. **Isolate environments and data.** Create a separate development Supabase project, migrate the full required baseline reproducibly, and stop E2E/seeding from using production. Document the owner and migration process for the existing `campusforge` shared database.
4. **Normalize IVB database privileges.** Revoke unnecessary browser-role grants on `attendance_overrides`; confirm function execute privileges and IVB table grants against migrations; separately remediate the other app’s advisor findings with its owner.
5. **Make an institutional biometrics decision.** Confirm whether Face++’s external data processing is acceptable. If yes, fix provider credentials in production and record approval/retention/consent terms; if not, disable the provider or complete the AWS/Mumbai liveness flow. Calibrate thresholds with genuine, consented captures and run the real-identity acceptance scenario.
6. **Complete biometric lifecycle controls.** Add and approve retention/deletion handling for check rows and templates, including student exit and consent withdrawal, before a live cohort relies on face checks.
7. **Validate Android on real devices.** Build/install a debug artifact and complete the 15-scenario plan in `ANDROID.md` on a physical Android phone; verify that the server stops credit at last heartbeat when service/network stops. Do not infer iOS support from Android code.
8. **Finish production reproducibility.** Connect the intended repository, add CI checks for typecheck/lint/tests/secret scans and a build environment with fonts available or self-hosted, then record deployment commit metadata.
9. **Resume Wi-Fi-controller work only after IT replies.** Forward `IT-REQUIREMENTS.md`; determine individual 802.1X identities vs shared Wi-Fi, controller/RADIUS access, AP-to-room mapping, agent host, and retention. Then implement the adapter/agent/ingest and source-of-truth transition specified in `ARCHITECTURE-network-presence.md`.

## 16. Exact point to resume development

Resume at **release safety and environment reconciliation**, before new feature work: address the credential exposure documented in `HANDOVER.md`, decide the Vercel SSO/custom-domain access policy, and separate development from the shared `campusforge` production database. Then resolve the Face++ production/privacy status and complete the Android real-device validation. The next substantial feature after those gates is campus Wi-Fi/RADIUS presence, and it remains blocked on the college IT answer requested in `IT-REQUIREMENTS.md`.

## 17. Access limitations and assumptions

- No credentials, password hashes, biometric values, or individual student records were included in this report. Secret values were not printed or decrypted.
- The Supabase metadata tools returned schema, grants, migration names, health checks and row counts. No data rows were queried or changed.
- Production Vercel settings were inspected read-only. No Vercel settings, secrets or deployments were changed. SSO protection was verified from project metadata; no successful public browser request was established during this audit.
- Face++ production failure, legacy-key disclosure/validity, admin demo credential exposure, and shared production/dev test behavior are **reported in the repository handover**, not re-proven by live account operations.
- No tests were run. The build failure is attributable to external font fetches in this restricted environment; the typecheck passed.
- Existing user modifications and untracked work were preserved. This audit added only `PROJECT_AUDIT.md` as its deliverable.
