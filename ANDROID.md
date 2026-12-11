# The Android shell

Native background attendance: a real Android foreground service that keeps the heartbeat
going while the phone is locked. No JavaScript timer, no third-party background plugin.

Wi-Fi fingerprinting is a separate, foreground-only trial using the `WifiScanner` Capacitor
plugin. It cannot start or alter attendance.

**Neither native feature has been verified on a physical phone yet.** TypeScript and focused
unit tests cover the bridge, but this machine has no Android SDK and could not access its
Gradle wrapper cache, so no APK was built. **Do not describe either native path as device
validated until the real-device procedures below have been completed.**

---

## What the native layer actually does

| | |
| --- | --- |
| Heartbeat | `POST /api/attendance/heartbeat` every **30s**, the same endpoint and the same body the browser sends |
| Service type | `specialUse` on Android 14+, `dataSync` below it |
| Wake lock | `PARTIAL_WAKE_LOCK`, bounded at 9 hours |
| Starts | only after `/api/attendance/punch-in` returns 200 |
| Stops | punch-out, lecture end, 401/403, 409, a FACE pause, force-close, FGS timeout |
| After reboot | **nothing runs** — no boot receiver exists, and the stored lecture id is discarded |
| Secrets in the APK | none. No Supabase key, no Face++ credential, no pepper |

The server is unchanged. No API route, no migration, no change to `ivb_heartbeat`, the
verification chain, device binding or Face++ configuration.

---

## Wi-Fi fingerprint trial scanner

The student trial page requests `ACCESS_FINE_LOCATION` and (Android 13+) `NEARBY_WIFI_DEVICES`
only after a tester taps **Scan now** or starts foreground scanning. Android requires location
permission and enabled system location services to return Wi-Fi scan results; this use is
disclosed because the trial estimates a coarse campus zone from BSSIDs. It does not declare a
location foreground-service type and does not scan in the background. Android may throttle
`startScan`; the UI records cached-result freshness and marks old observations uncertain. The
foreground interval is configurable from 30 to 300 seconds. Browsers and iOS use manual entry.

Before using the dashboard, an administrator with `MANAGE_NETWORKS` must enable
`IVB_WIFI_FINGERPRINT_TRIAL_ENABLED=true` on the server, apply migrations 44 and 45 in a reviewed
environment, and authorize a student UUID from **Admin → Network presence → Wi-Fi fingerprint
trial testers**. The student must separately accept the consent notice. Keep
`IVB_NETWORK_ATTENDANCE_ENABLED=false`; the trial API has no attendance mutation path.

The only seeded reference profile is the two actual 7th-floor classroom scans supplied for
this trial. No corridor, parking, or lower-floor samples are fabricated. A match is only a
comparison to the classroom fingerprint, not proof of floor-level presence, until real labeled
scans from those locations and multiple devices are collected.

## One-time setup

You need a **JDK 21** and the **Android SDK**. The easiest route is Android Studio, which
brings both:

1. Install [Android Studio](https://developer.android.com/studio).
2. Open it once and let it download the SDK (it will pick API 36 — the project targets it).
3. Point Gradle at the JDK Android Studio ships. In PowerShell:

```powershell
setx JAVA_HOME "C:\Program Files\Android\Android Studio\jbr"
```

Open a **new** terminal afterwards, then confirm:

```bash
java -version
```

If you would rather not install Android Studio, a standalone **JDK 21** plus the Android
`cmdline-tools` is enough; set `JAVA_HOME` and `ANDROID_HOME` and accept the SDK licences with
`sdkmanager --licenses`.

---

## Build a debug APK against your laptop (what you want for testing)

Testing against production would write real attendance rows to the shared database. Point the
shell at your own dev server instead.

**1. Find your laptop's LAN address.**

```powershell
ipconfig | Select-String IPv4
```

**2. Start the dev server.** It already binds `0.0.0.0`, so the phone can reach it.

```bash
npm run dev
```

**3. Point the shell at it and sync.** Use your address, not the example:

```bash
IVB_APP_URL=http://192.168.1.5:3000 npx cap sync android
```

**4. Build.**

```bash
npm run android:debug
```

The APK lands at `android/app/build/outputs/apk/debug/app-debug.apk`.

> Plaintext `http://` works **only** in debug builds. `android/app/src/debug/AndroidManifest.xml`
> allows cleartext and is not part of the release variant, so a release build physically cannot
> ship it. `capacitor.config.ts` also refuses to configure a plaintext origin for a production
> build.

## Build a release APK (production origin)

```bash
npx cap sync android
npm run android:release
npm run check:apk
```

`check:apk` must print **PASS** before the file goes anywhere. It inflates every entry in the
APK — DEX, resources, assets — and looks for the value of every secret in `.env.local`, the
`service_role` and `sb_secret_` markers, and an unapproved or plaintext origin.

---

## Install on the phone

Enable **Developer options → USB debugging** on the handset, plug it in, accept the
fingerprint prompt, then:

```bash
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
```

`adb` lives in `%LOCALAPPDATA%\Android\Sdk\platform-tools`. Without a cable you can copy the
APK to the phone and open it, allowing "install unknown apps" for your file manager.

---

## ⚠️ Read this before the first sign-in

**The app will be refused on its first sign-in, and that is correct.**

The Capacitor WebView is a different storage profile from Chrome, so the app presents a device
id the server has never seen. `ivb_check_student_device` refuses it with `DEVICE_NOT_BOUND` and
the student lands on `/login/device` while a request appears in the staff queue at
`/admin/devices`.

Approve it there once. It will not happen again on that handset unless the app is uninstalled.

Nothing about device binding was weakened to make the app work — the native id goes through
exactly the same pepper, hash and comparison as the browser id. See `resolveDeviceId` in
`src/lib/auth/device-id.ts`.

**Plan for this at rollout.** Sixty students installing on the same morning means sixty
approvals.

---

## The real-device test procedure

Do this on a physical phone with a **real lecture running** and a **test student** — not
`21CS019` (the e2e harness owns it) and not an account a real student is using.

Set up a lecture that is running now:

```bash
npm run seed -- --live
```

After each scenario, check the **database**, not the screen. This query is the ground truth:

```sql
select s.status,
       s.is_final,
       s.verified_seconds,
       s.percentage,
       i.start_time,
       i.end_time,
       i.last_heartbeat_at,
       now() - i.last_heartbeat_at as since_last_beat
  from attendance_sessions s
  left join attendance_intervals i on i.attendance_session_id = s.id
 where s.student_id = '<student uuid>'
 order by i.start_time desc;
```

And for why something changed:

```sql
select occurred_at, event_type, status, reason
  from verification_events
 where attendance_session_id = '<session uuid>'
 order by occurred_at desc
 limit 30;
```

### The fifteen scenarios

| # | Do this | Expect |
| --- | --- | --- |
| 1 | Punch in, lock the screen, wait **10 minutes** | Interval stays open; `last_heartbeat_at` keeps advancing; notification says "Attendance is counting" |
| 2 | Unlock, reopen the app | No new interval, no second session; screen matches the database |
| 3 | Press Home, screen stays on, wait 3 min | Beats continue |
| 4 | Airplane mode **60s**, then off | One interval throughout; nothing lost |
| 5 | Airplane mode **5 min**, then off | Interval closed at `last_heartbeat_at`; the gap earns nothing; notification said "Not counting" |
| 6 | Continue after scenario 5 | Face-required lecture: status `PAUSED`, high-priority notification, service stopped. Otherwise a new interval opens |
| 7 | `adb shell am force-stop edu.ivb.attendance` | Service gone; credit ends at the last beat; no interval left open |
| 8 | Swipe the app out of recents | Same as 7, via `onTaskRemoved` |
| 9 | Let the lecture reach `end_at` | `is_final` true; service stopped itself; ongoing notification cleared; **no alert** |
| 10 | Punch out in the app | Interval closed; service stopped |
| 11 | Revoke the session: `update app_sessions set revoked_at = now() where ...` | Next beat 401; service stops; alert shown |
| 12 | **Reboot the phone mid-lecture** | **Nothing restarts.** No new interval until the student opens the app |
| 13 | Keep the app open in the foreground while the service runs | Both beat; no double credit (the SQL 15s throttle absorbs it) |
| 14 | Replay a captured beat an hour later (see below) | Credited at `now()` only; no back-dating |
| 15 | Beat after punch-out | 409 `NOT_STARTED`; no row written |

For **14**, capture a request with Chrome DevTools remote debugging
(`chrome://inspect` with the phone attached) and replay it with `curl`, cookie included. The
point is that the response credits the *current* time and the old body changes nothing.

### Forcing the awkward cases

```bash
# Make the Android 15 six-hour limit fire in minutes instead of hours.
adb shell am compat enable FGS_INTRODUCE_TIME_LIMITS edu.ivb.attendance

# Push the device into Doze and confirm beats survive.
adb shell dumpsys deviceidle force-idle

# Confirm the service is genuinely foreground and running as the type we declared.
adb shell dumpsys activity services edu.ivb.attendance | grep -i "foreground\|type"

# Watch what the service is doing.
adb logcat -s IVBAttendance:* IVBHeartbeat:*
```

### Battery managers

On Xiaomi, Realme, Oppo, vivo and Samsung, add IVB Attendance to the battery whitelist
(**Settings → Battery → App battery usage → Unrestricted**) before testing, and then test
**again with it restricted** so you know what a student who never changes that setting will
experience. That second run is the one that predicts the real deployment.

---

## Known limits

- **Outages longer than about 90–150 seconds cannot be recovered silently** on a
  face-required lecture. The sweeper closes the interval, the next beat becomes a `RESUME`,
  and the face module demands a check the locked phone cannot provide. The service stops and
  raises a notification. This is the identity rule working, not a bug.
- **iOS has no equivalent** and is not built. There is no foreground-service analogue, and no
  honest way to hold a continuous locked-screen heartbeat.
- **No offline shell.** The app loads the live site; with no connection it shows the offline
  notice in `native/webdir/index.html`.
- **`specialUse` is unreviewed.** Direct APK distribution needs no review. Publishing to
  Google Play later will put the justification in `AndroidManifest.xml` in front of a reviewer.
