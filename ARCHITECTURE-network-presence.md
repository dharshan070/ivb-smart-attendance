# Network presence — attendance that survives a locked phone

**Status: reference design with local groundwork implemented.** Signed ingestion, the vendor-
neutral registry, identity review, calibration/classification, network attendance selection,
and guarded attendance reconciliation now exist. No vendor adapter, campus agent, or live data
integration exists yet; production feature flags remain off.

The requirement: attendance accrues while the student's device is on approved college Wi-Fi,
and only then — with the phone screen off, the browser closed, the page refreshed, or the app
backgrounded.

---

## 1. The one thing that decides the whole design

**No browser can tell you a phone is on Wi-Fi while that phone is asleep.** There is no API,
and there is no clever workaround:

| Approach | Why it fails |
| --- | --- |
| `navigator.connection` | Reports the *page's* connection type, and only while the page runs. Never sees the SSID |
| Service Worker timer | The OS suspends it with the tab. Not a scheduler |
| Web Push waking a worker | Vendors rate-limit push hard; ~15 min at best, and nothing while the phone is off |
| Background Sync | Fires on reconnect, not on a schedule. Periodic Sync has a ~12 h floor |
| Wake Lock | Only holds the screen on while the page is foreground — the case we are trying to escape |

So the signal cannot come from the phone. **It has to come from the network itself**, which
already knows continuously which devices are associated with which access point.

That single fact drives everything below.

---

## 2. Recommended architecture

```
  College Wi-Fi controller / RADIUS server
              │   (LAN only — not reachable from the internet)
              ▼
      ┌───────────────────┐
      │  On-campus agent  │   small service on a college machine
      │  polls or listens │   holds the read-only credentials
      └───────────────────┘
              │   HTTPS, signed with a shared secret
              ▼
   POST /api/presence/ingest        ← signed, feature-gated endpoint
              │
              ▼
      existing attendance RPCs         ← existing engine, unchanged
```

### Why an on-campus agent rather than talking to the controller directly

The application runs on Vercel. The Wi-Fi controller sits on the college LAN behind a
firewall and will not — and should not — be exposed to the internet. An agent inside the
network, making outbound HTTPS calls only, needs no inbound firewall holes and no public
controller. It is also where the controller credentials stay: they never leave the campus.

The agent is deliberately boring: read presence, post it, retry on failure. A few hundred
lines. If it dies, attendance degrades to the existing browser heartbeat rather than breaking.

### Why the existing engine does not change

This is the important part. The attendance engine already models exactly what is needed:

- `attendance_intervals` with `last_heartbeat_at`
- credit given only up to the last confirmed instant
- intervals that close and reopen, never overlap, one open at a time

A Wi-Fi association *is* a heartbeat — a better one. So this is not a new attendance system.
It is **a new source feeding the existing one**, in the same way the verification chain was
built to accept new checks without the engine being rewritten.

Concretely: `ivb_close_interval(id, at, reason)` already takes an explicit instant, so a
RADIUS `Accounting-Stop` at 14:32:07 closes the interval *at 14:32:07*. Requirement 2 —
"pause at that exact point" — is already expressible.

---

## 2a. The controller is a pluggable adapter, not a hard-coded vendor

No vendor is assumed. The database registry and signed normalized-observation contract are
vendor-independent; vendor adapters and an on-campus agent are still waiting on IT details.

```ts
interface PresenceSource {
  vendor: string;
  mode: "poll" | "push";                        // controller polling vs RADIUS accounting
  identityKind: "network_username" | "device_mac";
  reportsDisconnects: boolean;                  // exact stop time, or inferred from absence
  poll?(): Promise<PresenceObservation[]>;
  parse?(payload: unknown): PresenceObservation[];
  healthCheck(): Promise<{ ok: boolean; detail?: string }>;
}
```

Everything above the adapter consumes one normalised shape:

```ts
interface PresenceObservation {
  identity: { kind: "network_username"; username: string }
          | { kind: "device_mac"; mac: string };
  event: "ASSOCIATED" | "STILL_ASSOCIATED" | "DISASSOCIATED";
  accessPoint: string;
  ssid: string;
  observedAt: string;   // absolute instant; the engine credits only up to it
}
```

**`reportsDisconnects` is the flag that matters.** When it is false — every polling source —
a departure is only ever inferred from absence, so the interval closes at the **last confirmed
sighting**, never at the moment we noticed. That is the same rule as
`effective_interval_end = COALESCE(end_time, last_heartbeat_at)`. It is why a coarse polling
source is still safe: it under-credits rather than over-credits.

### What we will know as soon as IT answers

| Controller | Likely mode | Identity | Exact disconnects | Notes |
| --- | --- | --- | --- | --- |
| Any 802.1X / RADIUS | push | username | yes | Best case. Adapter parses accounting records |
| Cisco Meraki | poll | MAC | no | Cloud Dashboard API; may also be reachable without an agent |
| Cisco WLC / Catalyst Center | poll | MAC | no | Via Catalyst Center API or SNMP |
| Aruba Central / Instant | poll | MAC | no | Monitoring API |
| Ubiquiti UniFi | poll | MAC | no | Self-hosted controller, local read-only account |
| Ruckus / Omada / MikroTik | poll | MAC | no | Same shape, different endpoint |
| Something else entirely | — | — | — | The contract above is the whole integration surface |

The table is a research shortlist, not a commitment. Each row is confirmed against that
vendor's current API only when it is the one being built.

---

## 3. Two ways to read presence, in order of preference

### A. RADIUS accounting — best, if the college runs 802.1X

If the college Wi-Fi is WPA2/WPA3-**Enterprise**, every device session already produces
`Accounting-Start`, `Interim-Update` and `Accounting-Stop` records containing the **student's
own college username**, the device MAC, and the access point.

Why this wins:

- **Identity is authenticated.** The username comes from the student's own Wi-Fi login. No
  MAC registration, no MAC spoofing, no randomised-MAC problem.
- **Push, not poll.** Disconnects arrive as events with exact timestamps.
- **It already exists.** Most campuses log this for compliance regardless.

Interim-update interval must be lowered to about 60 seconds (often defaults to 5–15 min).

### B. Controller API polling — the fallback

If the Wi-Fi is a shared password (WPA2-Personal), there is no per-user identity, only a MAC
address. The agent polls the controller's "associated clients" endpoint every 30–60 s.

| Controller | Endpoint |
| --- | --- |
| Cisco Meraki | Dashboard API, `/networks/{id}/clients` |
| Ubiquiti UniFi | `/api/s/{site}/stat/sta` |
| Aruba Central | Monitoring API, `/monitoring/v2/clients/wireless` |
| Cisco WLC / Catalyst | Prime or DNA Center API, or SNMP |

**The catch: randomised MAC addresses.** iOS 14+ and Android 10+ invent a MAC per network.
It is *stable for that SSID*, so a one-time device registration works — but a student can
regenerate it, and "Private Address" toggling breaks the mapping. This path needs a device
registration step and an occasional re-registration prompt.

---

## 4. What this changes about the guarantee — read this twice

The current system proves: **a live browser session responded, repeatedly, from a device
someone was interacting with.**

The proposed system proves: **a device was associated with a campus access point.**

Those are not the same claim, and the new one is weaker in one specific way:

> A student can leave their phone in the lecture hall and go home. The Wi-Fi controller
> reports it as present all afternoon.

The current design makes that harder because the page had to stay open and reachable. So this
change buys a large usability win and pays for it in identity assurance. That is a legitimate
trade — but it must be a decision, not a surprise.

**Two mitigations that make it defensible:**

1. **Scope to the room, not the campus.** Count only while associated with the access points
   *in that lecture hall*. "Phone in a bag in the library" stops counting. This requires a
   mapping of AP names to rooms, and lectures gaining a room.
2. **Keep the face check at the boundaries.** Phase 7 is already wired for punch-in, resume
   and punch-out. Device continuously in the room, plus the right face at the edges, is a
   considerably stronger claim than either alone.

Recommendation: build 1 with this work, and treat 2 as the reason to finish Phase 7.

---

## 5. How each requirement is met

| # | Requirement | How |
| --- | --- | --- |
| 1 | Counts while on approved Wi-Fi | Controller/RADIUS presence drives `ivb_heartbeat` |
| 2 | Pauses when zone presence is lost | Fresh, server-validated AP events reconcile through the existing heartbeat; intervals close at the last confirmed heartbeat, which may under-credit between observations but does not invent time |
| 3 | Resumes on reconnect | A new interval opens — exactly what the engine does today |
| 4 | Refresh does not lose time | Already true. All state is in Postgres; the page only reads |
| 5 | Backgrounding does not stop it | The browser is no longer the source |
| 6 | Screen off does not stop it | Same |
| 7 | Server-side timestamps, not browser JS | Already true. Client clocks are logged as audit and never used |
| 8 | Do not count merely because the page is open | Implemented for `NETWORK` lectures: client heartbeat and punch routes cannot mutate their attendance. See §6 |
| 9 | No mobile data, no other Wi-Fi | Satisfied by construction — presence comes from the college controller |
| 10 | Network as source of truth | The design's whole basis |
| 11 | Identify what IT must provide | §7 |
| 12 | No double counting | Already guaranteed: `unique (attendance_session_id) where end_time is null` |
| 13 | Show accrued time and CONNECTED/PAUSED | `/api/attendance/status` already returns this and mutates nothing |
| 14 | Spoofing / device clock protection | Already handled; RADIUS is server-to-server and unreachable from a phone |

The local code now covers the source split, background ingestion, identity mapping, room zones,
and guarded attendance transitions. The deployment is still disabled and requires campus
integration and validation.

---

## 6. The one real change to existing behaviour

Today the browser heartbeat opens and extends intervals. Under this design, for a lecture with
network presence enabled, it must **stop being authoritative** — otherwise requirement 8 fails
and a student on mobile data with the page open would accrue time.

The migration adds `attendance_source` with `CLIENT` (today's behaviour) or `NETWORK`.
When it is `NETWORK`:

- the browser heartbeat becomes **read-only** — it returns the authoritative payload for the
  UI, and opens/extends nothing;
- only `/api/presence/ingest` moves attendance.

This keeps both modes alive. A lecture in a hall with no controller coverage still works the
way it does today, and nothing already tested is thrown away.

---

## 7. What the college IT team must provide

**If 802.1X / WPA-Enterprise (preferred):**

- Permission to add an accounting target, or read access to the RADIUS accounting log/database
- The RADIUS shared secret, and UDP 1813 reachable from the agent host
- Interim-update interval reduced to ~60 s
- Confirmation that the RADIUS username maps to something in `students`

**If shared-password Wi-Fi:**

- Read-only API credentials for the controller (Meraki API key, UniFi local read-only account,
  Aruba token, …) and its URL
- The exact SSID name(s) that count as "college Wi-Fi"

**Both cases:**

- A small always-on host inside the network for the agent — a VM, a Raspberry Pi, or an
  existing server. Outbound HTTPS only; no inbound ports
- A list of access points with the room each covers, for per-room scoping
- Their view on retention: association records are personal data and reveal movement around
  campus. Decide what is kept and for how long, and write it down

---

## 8. Honest risks

| Risk | Consequence | Mitigation |
| --- | --- | --- |
| Randomised MACs (non-802.1X only) | A student silently stops being tracked | Registration + a "your device is not being seen" warning on the student's screen |
| Phone left in the hall | Attendance without the student | Per-room AP scoping, plus face checks at boundaries |
| Agent or controller outage | No presence signal at all | Existing stale-interval sweeper closes at the last confirmed heartbeat; the admin dashboard marks stale/unhealthy reports. Notification delivery is not configured yet. |
| Controller clock drift | Intervals land at wrong instants | Agent stamps against the server's clock, not the controller's |
| Weak AP coverage at the room edge | Flapping between APs | Treat any AP in the room set as present; add a short dwell before closing |

The third row is the one to hold firm on: when the presence source goes quiet, the honest
answer is "we stopped being able to confirm", not "assume they stayed".

---

## 9. What blocks starting

**[IT-REQUIREMENTS.md](IT-REQUIREMENTS.md) is written to be forwarded to the college IT team
as-is.** It asks for read-only access and requests exactly one configuration change (a RADIUS
timer), with the reason given.

Everything hinges on its first question:

> **Does each student have their own Wi-Fi login, or is there one shared password?**

Individual logins mean the network already knows students by name: no device registration,
nothing broken by MAC randomisation, and exact disconnect times. A shared password means we
see only a hardware address, students must register a device, and modern phones randomise
those addresses.

Until that is answered, keep registered controllers and APs disabled. A vendor adapter written
before learning which equipment is installed would be guesswork.

---

## 10. Remaining build and rollout steps

1. Obtain the controller model/version, supported identity source, AP inventory, SSIDs, and
   college retention decision from IT.
2. Implement its adapter and the outbound-only campus agent with authenticated retry behavior.
3. Apply migration 44 to an isolated development Supabase branch/database and run database
   acceptance tests. No branch currently exists for this project.
4. Populate verified AP/zone mappings and real calibration samples; validate roaming and room
   boundaries on site.
5. Configure an approved scheduler for the protected recovery route and an alert destination.
   Verify the Vercel plan supports the required cadence before enabling it.
6. Obtain institutional approval before enabling either production presence flag.
