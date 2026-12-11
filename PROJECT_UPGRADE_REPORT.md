# IVB Presence Upgrade — Implementation Report

**Status: guarded local implementation complete; not production-ready.** No migration was applied and no deployment was made. Existing working authentication, attendance RPCs, verification chain, face flow, device binding and CIDR allowlist were left in place.

## Existing features inspected and skipped

- Existing `PresenceSource` contract, attendance engine, face checks at punch-in/resume/punch-out, IP/CIDR checks, device binding, faculty/admin authorization and attendance math were reused, not replaced.
- No vendor-specific controller API was implemented because controller manufacturer/model/API access remain unknown.
- Network attendance transitions are implemented but not enabled by default; both ingestion and network-attendance feature flags remain false. Vendor-specific observation semantics and physical room accuracy still require campus validation.

## Implemented in this change

- Added an additive, local-only migration for controller registry, zones, AP/BSSID mappings, verified network identity mappings, calibration samples, idempotent observations and controller health history.
- Added `POST /api/presence/ingest`, disabled unless explicitly enabled. It uses timestamped HMAC-SHA256 signatures, replay-window checks, payload validation, enabled controller/AP checks, verified identity mapping, keyed identity hashes and event uniqueness. Attendance reconciliation additionally requires its separate feature flag and an explicitly network-sourced lecture.
- Added a pure multi-AP nearest-neighbour fingerprint classifier with confidence, supporting measurements, freshness, minimum AP count, stale-data handling, source compatibility controls and cross-zone ambiguity detection. Phone samples are excluded by default from controller classification.
- Removed `next/font/google` build-time font downloads and switched to system sans/mono fallbacks. Existing colors, spacing and component styles remain unchanged. The Material Symbols stylesheet still uses Google's runtime CDN; icons may fall back to ligature text when offline.
- Added four focused classifier unit tests.
- Added capability-gated `/admin/presence` configuration/import API and admin page for disabled controller registration, zones, AP/BSSID mapping and calibration CSV import. Controller/AP rows are created disabled; controller secrets are refused in configuration metadata. JSON and single-sample ingestion are also supported by the API.
- Added an admin-authorized simulator API and dashboard control. It is unavailable in production, requires an explicit development flag, classifies in-memory classroom/corridor/ambiguous/roaming/stale scenarios, and never persists data or changes attendance.
- Added an admin-only calibration preview endpoint and UI. It loads up to 500 persisted calibration samples filtered by source and optional zone, validates the submitted multi-AP readings, and returns the existing classifier's explainable result without writing observations or affecting attendance.
- Separated observation freshness from calibration freshness: scans default to a 90-second validity window, while calibration fingerprints remain eligible for up to 30 days. Admin preview accepts an optional scan capture time and simulation now exercises stale observations without making the calibration stale.
- Added signed controller health ingestion at `POST /api/presence/health`, using the same 90-second timestamped HMAC-SHA256 replay protection as observation ingestion. Reports are idempotent by controller/event ID. The admin view shows disabled, healthy, unhealthy, missing or stale (>5 minutes) reports; missing reports are not treated as proof of hardware failure.
- Added student self-claim, status and withdrawal endpoints for network usernames or device MACs. Values are normalized and keyed-hashed server-side; raw values are never stored or returned. Claims remain pending until a staff member with `MANAGE_NETWORKS` verifies them. The admin review API/page shows no raw identifier and records the verifying faculty ID; only verified active mappings are eligible for signed observations.
- Completed calibration data-entry surfaces: direct manual sample entry, CSV file upload with quoted fields/escaped quotes/multiline records, and JSON file upload. Imports validate group consistency, distinct AP readings, RSSI range, and configured per-import size/count limits.
- Added multi-AP presence state tracking for roam/reconnect handling. It selects the newest event per AP, fails closed on equal-time disconnects, and requires a fresh enabled AP mapped to the lecture zone.
- Added feature-flagged server-side attendance reconciliation to signed controller ingestion. Verified identity mappings only; observations older than two minutes or more than 30 seconds in the future are rejected. Entry/resume uses the existing attendance RPCs, face readiness, and campus CIDR checks when required. Live location requires a recent RSSI cohort from at least two enabled in-zone APs and a current controller-source calibration match against all configured calibrated zones; missing, stale, low-confidence or ambiguous fingerprints fail closed. Losing in-zone AP association pauses via the attendance engine. Idempotent retries rerun reconciliation for recovery; simulated observations never enter this path.
- Added per-lecture `CLIENT`/`NETWORK` attendance source selection, gated by both presence feature flags, an eligible zone, and enabled controller/AP mappings. Existing lectures retain `CLIENT` as the migration default.
- Guarded student punch/heartbeat routes from writing network-sourced lectures. The student session screen polls read-only status and waits for controller detection; it does not send browser or native heartbeat writes for network attendance.
- Added capability-protected enable/disable controls for controllers and APs; new infrastructure starts disabled.
- Completed zone editing (name, kind, floor, eligibility) and disabled-AP remapping/label updates. Remapping is refused while an AP is enabled to prevent live zone transitions from silently moving presence.
- Added atomic, database-backed per-controller ingress throttling (5,000 requests per minute) with service-role-only execution and periodic bucket cleanup.
- Added `GET /api/presence/reconcile`, protected by `CRON_SECRET`, with a rotating batch of verified identity mappings. It re-evaluates fresh observations after an interruption; it is inert while either presence flag is off.
- Added an optional Next.js build output directory to work around cloud-sync locks on `.next`.

## Files created or modified

Created:

- `supabase/migrations/20261206010000_ivb_44_presence_calibration.sql`
- `src/app/api/presence/ingest/route.ts`
- `src/app/api/presence/health/route.ts`
- `src/app/api/presence/reconcile/route.ts`
- `src/app/api/student/network-identity/route.ts`
- `src/app/api/admin/presence/identities/route.ts`
- `src/lib/presence/signature.ts`
- `src/lib/presence/calibration-csv.ts`
- `src/lib/presence/fingerprint.ts`
- `src/lib/presence/state.ts`
- `src/lib/presence/attendance.ts`
- `tests/presence-fingerprint.test.ts`
- `tests/presence-signature.test.ts`
- `tests/calibration-csv.test.ts`
- `tests/presence-state.test.ts`
- `src/app/admin/presence/page.tsx`
- `src/app/admin/presence/PresenceBoard.tsx`
- `src/app/api/admin/presence/route.ts`
- `src/app/api/admin/presence/simulate/route.ts`
- `src/app/api/admin/presence/preview/route.ts`
- `src/app/student/profile/NetworkIdentity.tsx`
- `src/app/admin/presence/IdentityReview.tsx`

Modified:

- `src/app/layout.tsx`
- `src/app/globals.css`
- `src/lib/database.types.ts`
- `src/app/student/profile/page.tsx`
- `src/app/admin/presence/page.tsx`
- `.env.example`
- `.gitignore`, `next.config.ts`, `tsconfig.json`
- Attendance API routes, faculty lecture creation, and student session files
- `PROJECT_UPGRADE_REPORT.md`

## Prepared database migration

Migration 44 is additive and not applied. New tables use forced RLS, no browser policies, and service-role-only grants. It adds the server-observed campus-network gate and rate-limit buckets for observations. Constraints cover vendor/mode, zone type, BSSID uniqueness, verified identity uniqueness, RSSI range, event idempotency and measurement JSON shape. The local types were extended for tables and RPCs used by the endpoints.

## Tests and checks

- `npm run typecheck`: **passed** after live fingerprint gating.
- `npm run lint`: the full lint run passed earlier; a final targeted ESLint run covering the changed presence routes, attendance logic and admin UI also **passed**. A later full rerun stalled in the OneDrive workspace.
- Focused presence/calibration tests: **17 passed**; focused fixed-timezone acceptance test: **passed**.
- `NEXT_DIST_DIR=.next-build npm run build`: **passed** after the live fingerprint changes, including static generation and all presence/student/admin API routes. The default `.next` tree had a cloud-sync reparse point that blocked writes; the isolated output directory works around it.
- `git diff --check`: **passed**; Git emitted only expected LF/CRLF working-copy warnings.
- `npm test`: **96 passed, 33 failed, 1 skipped** across 13 files. Thirty-two database-dependent cases could not resolve the configured Supabase host (`ENOTFOUND iaxceqbqdatjejmoxued.supabase.co`); required isolated test data was also unavailable. One static timezone-format test initially found two UI files and now passes after both were corrected. No seed command or migration was run.
- Full database acceptance/engine tests require an isolated, reachable development Supabase database. The current test suite contacts the configured project, so do not seed it while project notes identify the database as shared with production.
- No database migration was applied, and no live controller or phone hardware was available.

## Remaining work and external dependencies

- Vendor adapter or on-campus push/poll/RADIUS agent. Push ingestion is vendor-independent infrastructure; poll mode remains configuration metadata until IT provides supported API details.
- Controller credential provisioning and rotation; credentials must stay on the authorized campus agent and out of app metadata.
- A production scheduler for `/api/presence/reconcile` and a staff uncertainty-review workflow. The connected Vercel team is on Hobby; its cron cadence is daily, which is unsuitable for attendance recovery. Once the campus agent exists, it can call the protected endpoint every minute; otherwise a suitable Vercel plan/scheduler is required ([Vercel cron limits](https://vercel.com/docs/cron-jobs/usage-and-pricing)).
- Controller outage notifications. Signed health ingestion and stale/unhealthy dashboard status exist, but no alert delivery is configured.
- Live multi-AP location classification requires real controller RSSI events from at least two APs within the 90-second scan window and fresh controller-source calibration samples across the candidate campus zones. Until those are imported and validated, network attendance intentionally fails closed.
- Persistent simulation event storage; simulation remains dev-only, in-memory, and isolated from attendance.
- Isolated database migration integration tests and a reviewed production rollback plan.
- No Supabase development branch exists. The connected project is healthy and its migration history ends at version 43; migration 44 remains local. Do not test destructive/fixture-based suites against the shared production project.

## Security and production readiness

Ingestion and network attendance are fail-closed and disabled by default. Both server flags must be enabled. A shared signing secret of at least 32 characters is configured only on the server and authorized campus agent. Signatures cover the exact raw body and timestamp. Retries are idempotent by controller/event ID. Identity values are keyed-hashed; raw usernames/MACs and controller payloads are not persisted. A database-backed limit caps accepted events at 5,000 per controller per minute. Attendance transitions use the existing SQL engine and preserve configured face and campus IP checks.

This is not production-ready. Do not enable either presence flag until the migration is applied in an isolated environment, agent credential rotation is reviewed, the fixed ingress limit is validated against expected campus volume, retention is agreed, and real campus tests validate AP identity semantics, event cadence, roaming and room boundaries. Add outage alerts and a scheduled reconciliation cadence before production.

## External dependencies and required college IT information

- Controller manufacturer, model/version, management API documentation, supported identity type and authorized read-only credentials.
- SSIDs, AP inventory/BSSIDs, AP-to-room mapping, controller/RADIUS identity semantics, push/poll capabilities and disconnect timestamp quality.
- On-campus agent host and outbound HTTPS path; AP-to-zone/floor plan; retention/privacy policy.
- Consented measurements from classrooms and parking, with measurement source/device categories kept distinct. No fabricated production calibration data is included.

## Operating costs

The implementation adds no paid service. Operating cost cannot be promised as zero until the Supabase/Vercel plans, observation volume, retention, agent hosting and controller licensing are confirmed.
