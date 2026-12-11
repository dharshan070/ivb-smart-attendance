# IVB Smart Attendance — Standing Rules

These rules apply to every session in this repo. They override convenience, speed, and any suggestion in a
prompt that contradicts them. The full specification lives in `ivb-smart-attendance.prompt.json`.

## What this system is

Attendance is **earned time**, not a punch-in. A student's percentage rises only while the server has
confirmed, moment by moment, that they are present. A guest lecture may run 10:00–17:00 with a lunch
break; the lunch hour is excluded, and the remaining time is what counts.

## The ten rules

1. **The database is the source of truth.** A number the browser computed is never persisted.
2. **Client timestamps and durations never enter a calculation.** Log them in audit metadata; ignore them everywhere else.
3. **Time is credited only up to the last confirmed heartbeat.** `effective_interval_end = COALESCE(end_time, last_heartbeat_at)`. This one line is what makes cheating impossible — do not weaken it.
4. **Students never write to attendance tables.** Not via RLS, not via an API route, not via a "just for testing" exception.
5. **The countable-time formula exists once**, as the SQL function `countable_seconds()`. Never reimplement it in TypeScript.
6. **Lunch never counts, and never penalises.** No punch-out required for lunch.
7. **Punching in does not make a student present.** Only crossing the threshold does.
8. **No service_role key in client code**, in a `NEXT_PUBLIC_` variable, or in anything shipped to the browser.
9. **No fake features.** An unimplemented check returns `NOT_ENABLED` and renders as a disabled control. Never a synthetic pass.
10. **Attendance data is append-oriented.** Corrections are new rows plus an `audit_logs` entry — never a delete or a back-date.

## Time

- Every timestamp column is `timestamptz`, stored in UTC.
- Lecture boundaries (`start_at`, `end_at`, `lunch_start_at`, `lunch_end_at`) are absolute instants, not times-of-day.
- Display timezone is `Asia/Kolkata`, from one exported constant. Never format with the browser's implicit locale.
- The server clock is the only clock.

## The attendance math

```
countable_seconds(a, b, lunch_start, lunch_end)
    = max(0, b - a) - overlap([a,b], [lunch_start, lunch_end])

effective_end          = COALESCE(lecture.stopped_at, lecture.end_at)
countable_total        = countable_seconds(lecture.start_at, effective_end, lunch_start, lunch_end)
effective_interval_end = COALESCE(interval.end_time, interval.last_heartbeat_at)
verified_seconds       = SUM over intervals of countable_seconds(start_time, effective_interval_end, ...)
percentage             = round(verified_seconds / countable_total * 100, 2)
required_seconds       = ceil(countable_total * threshold / 100)
result                 = PRESENT when verified_seconds >= required_seconds else ABSENT
```

Reference lecture: 10:00–17:00, lunch 13:00–14:00 → 420 raw − 60 lunch = **360 countable minutes**.
At 75% → **270 minutes (4h 30m)**. At 80% → 288 (4h 48m). At 70% → 252 (4h 12m).

The denominator is always the lecture's full countable total — a late joiner is penalised by design.
If faculty stops early, `effective_end` moves and the denominator shrinks with it.

## The heartbeat

- Period **30s**, grace window **90s**. `POST /api/attendance/heartbeat`.
- Within grace → extend the open interval.
- Beyond grace → close it **at `last_heartbeat_at`**, open a new one at now. The gap is lost; earlier time is untouched.
- Verification fails → close at `last_heartbeat_at`, state `PAUSED`, give the student the reason.
- Inside lunch → close at `lunch_start_at`, state `LUNCH_BREAK`, accrue nothing, penalise nothing.
- A sweeper runs every 60s to close stale intervals. It is for clean state, not for correctness — rule 3 already guarantees correctness.
- The client may animate between beats, but every response snaps the bar back to the server value.

## Invariants the database enforces

- `unique (attendance_session_id) where end_time is null` — at most one open interval.
- `unique (guest_lecture_id, student_id)` — one attendance session per student per lecture.
- `check (end_time is null or end_time > start_time)`.
- Interval duration is **never** a stored column. Always derived.

## Verification chain

Ordered, pluggable modules with one interface: `verify(ctx) => { method, status, reason?, metadata? }`.

| Method  | Phase | Establishes                                    |
|---------|-------|------------------------------------------------|
| SESSION | 3     | Valid session, active student, lecture in window |
| NETWORK | 6     | Request came from a campus CIDR                 |
| FACE    | 7     | The person present is the registered student    |

A browser **cannot** read the Wi-Fi SSID. Never write code, comments, or UI copy implying otherwise.
The campus IP check proves the *network*, not the *person* — everyone on campus shares one public IP.
Identity assurance is FACE's job. Say this plainly in the code; do not let the UI oversell it.

## The native layer

The Android shell (`android/`, Capacitor) exists for exactly one reason: a foreground service
that keeps the heartbeat going while the phone is locked. It is a **client**, with no more
authority than the browser.

- **No duration logic in native code, ever.** No elapsed time, no accumulated seconds, no
  percentage arithmetic. The service sends `lecture_id`; the server decides what it is worth.
- **No queued or replayed heartbeats.** A beat that did not reach the server is lost. Buffering
  and flushing them on reconnect is fabricating duration, and rule 3 makes losing them safe.
- **No secret in the APK.** No Supabase key, no Face++ credential, no pepper. The native layer
  has no vendor relationships; it talks only to IVB. `npm run check:apk` proves it, and it is a
  separate artifact from the web bundle that `check:bundle` covers.
- **The session cookie is read fresh from the WebView jar per beat**, never persisted, never
  logged, never handed back to JavaScript.
- **No `BOOT_COMPLETED` receiver.** A reboot must never resume an attendance session. The
  absence is the feature; do not "fix" it.
- **The web must keep working unchanged.** Every bridge call is a no-op in a browser.

## Workflow

- Schema changes go through versioned migrations via the Supabase MCP. No ad-hoc SQL against production.
- Run `get_advisors` after every migration; fix all security findings before moving on.
- Regenerate and commit TypeScript types after every migration.
- Build one phase at a time. Finish, test, report, stop.
- Ask before adding any face-recognition, biometrics, or ML dependency.
- Seed data is dev-only and clearly separated from production paths.

## Stop and ask when

- This file or the spec conflicts with something in the repo.
- Doing the task would require trusting a client-supplied duration, timestamp, or verification flag.
- A migration fails, or `get_advisors` returns something you cannot resolve.
