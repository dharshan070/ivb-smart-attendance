# IVB Wi-Fi fingerprinting trial

## Status

The isolated trial mode is implemented locally. It is **disabled by default**, no Supabase migration was applied, no production attendance data was touched, and no deployment was made. The trial endpoint has no attendance RPC imports or writes.

## Implemented

- Added a separately gated `IVB_WIFI_FINGERPRINT_TRIAL_ENABLED` mode; the sample `.env.example` keeps it `false`.
- Added staff authorization for test student accounts through the existing `MANAGE_NETWORKS` capability and explicit student consent before opening a session or collecting scans.
- Added migration 45 with isolated tester authorization, session, and labeled sample tables. Tables force RLS and grant data access only to `service_role`. Database triggers re-check consent, tester ownership, and active sessions when starting sessions or saving scans. It does not alter attendance tables, attendance functions, or migration 44.
- Seeded only the two supplied 7th-floor classroom readings. Scan 2 preserves the missing AP01 5 GHz reading. No corridor, parking, or lower-floor measurements are fabricated.
- Added an explainable trial classifier based on BSSID overlap, RSSI deviation, missing radios, per-AP relative signal ordering, support across AP groups, freshness, and ambiguity. It does not estimate distance or calibrated probabilities and does not rely on Wi-Fi channel numbers.
- Added preliminary `MATCH`, `MISMATCH`, and `UNCERTAIN` results. A result refers to the supplied classroom fingerprint or previously labeled samples; it is not proof that a student is physically on the 7th floor.
- Added foreground Android scanning through a separate Capacitor plugin. It collects BSSID, RSSI, frequency/band, per-reading age, connected SSID/BSSID when Android exposes them, connection status, and scan timestamp. Runtime permissions are requested only when the tester initiates a scan. The plugin reports throttled/cached/permission-unavailable results and performs no background scanning.
- Added a configurable 30–300 second foreground interval, hidden-page pause, scan status, connected network, detected AP readings, experimental similarity, selected actual location, history, session timer, and error-rate display.
- Added manual scan-data entry for browser/iOS or devices without native scan support. Manual scan age is recorded as unmeasured; the tester supplies the real capture time.
- False acceptance and false rejection rates remain hidden until there are at least 10 labeled samples for each positive and negative class. These are trial measurements, not production performance estimates.

## Dataset and classification limits

Only the provided 7th-floor classroom has reference readings. The 7th-floor corridor and the 3rd, 2nd, 1st, ground, and parking areas have no supplied fingerprints. The system does not infer that a person is on the 7th floor merely because IVB_Wifi is connected, and it must not be used to enforce attendance until real labeled samples from those locations and multiple phone models are collected and evaluated.

The score combines BSSID coverage, RSSI similarity, and relative AP signal ordering with configurable source-code thresholds. Device radios, scanning cadence, walls, roaming, and interference can change these readings. The score is experimental, not a location probability.

Unit tests use clearly synthetic fixtures to exercise match/mismatch/ambiguity behavior; those fixtures are not inserted into Supabase or presented as field measurements. Runtime calibration and dashboard records come only from tester-entered scans or Android scan results.

Android Wi-Fi scanning requires runtime location and nearby Wi-Fi access, and Android may throttle requests (foreground scan limits are platform controlled). The scan interval does not override those restrictions. iOS does not expose this native Wi-Fi scan interface in this project; use manual entry there.

Withdrawing consent stops future scans and ends the current session. Previously saved trial samples remain available to authorized trial staff until removed; this is disclosed before consent.

## Setup

1. Review and apply Supabase migrations 44 and 45 in the approved order in a reviewed environment. They are prepared locally only; this task did not apply them.
2. Set the server-only environment flag `IVB_WIFI_FINGERPRINT_TRIAL_ENABLED=true` only for the trial environment. Keep `IVB_NETWORK_ATTENDANCE_ENABLED=false` and `IVB_PRESENCE_INGEST_ENABLED=false`.
3. Sign in as an administrator or staff member with `MANAGE_NETWORKS`, open **Admin → Network presence**, and authorize a test student by UUID.
4. The student opens **Wi-Fi trial**, reads and accepts the consent notice, chooses a non-identifying device category, and starts a session.
5. At each location, select the actual location before scanning. On Android tap **Scan now** and grant the requested foreground permissions, or enter a real scan with its actual capture time. Repeat with multiple devices and readings at each listed location.
6. Compare labeled confusion results after enough samples. Do not switch on attendance enforcement based on trial scores alone.

## Android APK

The project requires JDK 21 and Android SDK/API 36; see [ANDROID.md](ANDROID.md). From PowerShell at the project root:

```powershell
npx cap sync android
npm run android:debug
```

The debug APK is written to `android/app/build/outputs/apk/debug/app-debug.apk`. On this machine, the APK build could not run because no Android SDK is configured and the Gradle wrapper cache was inaccessible. No APK was produced or installed.

## Checks

- `npm run typecheck`: passed after the final route and dashboard changes.
- Focused fingerprint/native bridge/presence/calibration tests: **54 passed across 6 files**.
- Date-format acceptance test: **1 passed** after switching the history timestamp to the app's Asia/Kolkata formatter.
- `npm run lint`: passed after adding the configured Next build outputs to ESLint's generated-file ignore list; trial and source files lint cleanly.
- Full `npm test`: **107 passed, 32 failed, 1 skipped** (140 total). The failures are database-backed acceptance/engine checks that could not resolve `iaxceqbqdatjejmoxued.supabase.co` (`getaddrinfo ENOTFOUND`); four seed-dependent checks then reported that the database must be seeded. The local date-format acceptance check passed on rerun. These failures do not verify the SQL migration.
- Isolated Next production build passed after the final code changes and included `/student/wifi-trial`, `/api/student/wifi-trial`, and `/api/admin/presence/trial-testers`. Generated build output was removed after verification.
- Android Gradle build: blocked; Android SDK is not configured, and the wrapper could not access its Gradle cache lock. No APK was produced.
- Database migration execution/integration checks: blocked because local Docker/Postgres is unavailable and the configured Supabase hostname did not resolve. Migration 45 remains prepared locally and unapplied; no production migration was run.
- `git diff --check`: passed (Git only reported existing line-ending conversion warnings).

## Production readiness

This is a **trial-only local implementation**, not production attendance enforcement. Apply and review migrations 44–45 in an isolated database, run the live privacy/permission checks on supported Android models, gather real exclusion-zone measurements, and measure false acceptance/rejection across devices before any deployment. Keep all network attendance flags off. Do not treat the supplied single classroom location profile as sufficient to distinguish the whole 7th floor from the corridor or nearby levels.
