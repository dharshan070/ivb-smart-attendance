# IVB Smart Attendance

A guest-lecture attendance system in which **attendance is earned time, not a punch-in**. A
student's percentage rises only while the server has confirmed, moment by moment, that they
are present.

The standing rules are in [CLAUDE.md](CLAUDE.md). The full specification is
`ivb-smart-attendance.prompt.json`. Where this README and those disagree, they win.

Going to production? Read [DEPLOYMENT.md](DEPLOYMENT.md) — it covers the secrets you cannot
rotate without consequences, the first administrator, and what to check once it is up.

---

## Getting started

```bash
npm install
```

Copy `.env.example` to `.env.local` and fill in `SUPABASE_SERVICE_ROLE_KEY` (Supabase
dashboard → Project Settings → API Keys → `service_role`). Everything else is pre-filled.

```bash
npm run seed          # dev-only data: 20 students, 2 faculty, 1 admin, 1 lecture
npm run dev           # http://localhost:3000
```

| Command | What it does |
| --- | --- |
| `npm run dev` | Development server |
| `npm run build` | Production build |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run test` | The engine suite, against the real database |
| `npm run seed` | Dev-only seed data (`-- --live` shifts the lecture to run now) |
| `npm run e2e` | HTTP walkthrough against a running dev server |
| `npm run check:bundle` | Prove no secret value reached the client bundle — run after `build` |
| `npm run migrations:dump` | Write applied migrations into `supabase/migrations/` |

`check:bundle` reads the actual built files and searches for the actual secret *values*, and
it says out loud which secrets it could not search for because they were unset. An unset
secret is not a checked secret. Wire it into CI ahead of any deploy.

---

## The attendance math

```
countable_seconds(a, b, lunch_start, lunch_end)
    = max(0, b - a) - overlap([a,b], [lunch_start, lunch_end])

effective_end          = COALESCE(lecture.stopped_at, lecture.end_at)
countable_total        = countable_seconds(start_at, effective_end, lunch_start, lunch_end)
effective_interval_end = COALESCE(interval.end_time, interval.last_heartbeat_at)
verified_seconds       = SUM over intervals of countable_seconds(start_time, effective_interval_end, …)
percentage             = round(verified_seconds / countable_total * 100, 2)
required_seconds       = ceil(countable_total * threshold / 100)
result                 = PRESENT when verified_seconds >= required_seconds else ABSENT
```

Reference lecture 10:00–17:00 with a 13:00–14:00 lunch → 420 raw − 60 lunch = **360
countable minutes**; at 75% that is **270 minutes**. The system derives those numbers from
the lecture's own boundaries — none of them is stored or hard-coded.

`effective_interval_end = COALESCE(end_time, last_heartbeat_at)` is the line that makes
over-crediting impossible. Everything else is bookkeeping around it.

---

## Where things live

```
src/
  app/
    login/                  one page for all three roles; set-secret and 2FA steps
    student/ faculty/ admin/  role shells, each guarded before it renders
    api/                    every mutation; all server-only, all service-role
  lib/
    auth/                   identifier branches, policy, sessions, capabilities, guards
    verification/           the pluggable chain — SESSION now, NETWORK and FACE later
    attendance/             chain wiring and tamper detection
    supabase/               the service client and a typed RPC map
    status.ts               the state machine and the words the product uses for it
    time.ts                 Asia/Kolkata formatting — display only, never a calculation
  proxy.ts                  deny-by-default outer gate
scripts/                    seed, e2e walkthrough, migration dump — dev only
tests/                      the engine suite
design/                     the supplied Stitch design packs (source of truth for UI)
```

### The database is the source of truth

Every number a student is graded on is computed in SQL and read back. The countable-time
formula exists once, as `countable_seconds()`. Punch-in, heartbeat, punch-out and the
sweeper are each a single PL/pgSQL function running in one transaction, so `now()` is
Postgres's clock and two concurrent punch-ins collide on a unique index rather than racing
through application code.

### Nothing reaches the tables from a browser

Authentication is a custom opaque session token, so there is no Supabase JWT and no
`auth.uid()` for a policy to match. Every IVB table therefore has RLS enabled with **no
policies at all**, and privileges revoked from `anon` and `authenticated`. The browser
cannot read or write a single row; every read and write goes through a server route that
resolves the session first and filters by that principal itself.

---

## The live screen never adds a second of its own

`LiveSession.tsx` contains no timer that accumulates and no arithmetic on a duration. Every
figure on it came from a server response. The ring and bar animate between beats, but only
as a CSS transition from the previous **server** value to the new **server** value — they
tween, they never extrapolate. A student watching through a dead network sees the number
sit still, which is the truth: unverified time is worth nothing.

The client sends its own clock with each beat. The server records a `CLOCK_SKEW` event when
it disagrees by more than five minutes, and ignores the value. A phone five hours out earns
exactly what a correct one earns.

---

## Network verification, and exactly what it proves

A lecture can require that requests arrive from a college address range, managed under
**Campus network** (`MANAGE_NETWORKS`).

It proves the **network, not the person.** Every student on campus shares one public
address, so a student sitting in the hall can pass this check on behalf of a friend who is
at home. A browser also cannot read which Wi-Fi network a device is joined to — nothing in
this codebase or its copy claims otherwise. It is a coarse gate. Establishing that the
person accruing time is the registered student is what facial verification is for.

Two behaviours worth knowing:

- **An empty allowlist is not a pass.** A lecture that requires the network with no range
  switched on fails every student closed, with a reason that says so, rather than waving
  everyone through. The lecture form refuses to set the flag until a range exists.
- **Ranges are switched off, never deleted.** A range that was active while attendance was
  earned is part of the explanation for that attendance.

The address is read from the trusted proxy header on the server, never from a request body,
and the parser rejects anything carrying a netmask — `10.20.0.0/16` is a range, not an
address, and Postgres would otherwise have matched it against the very range it names.

---

## Facial verification — AWS Rekognition

The adapter is written; it activates when `IVB_FACE_PROVIDER=aws-rekognition` and AWS
credentials are present. Until then `none` is the default, a lecture requiring a face check
**fails closed**, and the lecture form refuses to set the flag at all.

**Why this vendor**, in order of what actually decided it:

1. **Face Liveness is purpose-built.** Most alternatives match faces well and have no
   liveness at all, which would let a printed photo earn a day's attendance. This is the
   requirement that eliminated most of the field.
2. **It runs in ap-south-1 (Mumbai)**, so students' biometric data stays in India. For a
   college holding biometrics under the DPDP Act, that is the difference between a
   defensible choice and an awkward conversation.
3. **The flow is server-authoritative by construction.** *This* server creates the liveness
   session; the browser only performs the challenge against it; *this* server then fetches
   the verdict and the reference frame from AWS directly. The browser never uploads an image
   to us and never carries a result.

**Where the biometric lives:** in a Rekognition collection, not in this database. We store
only the FaceId. That is exactly why `deleteTemplate` is part of the provider interface —
withdrawing consent has to remove AWS's copy, or the withdrawal is true in our database and
false in the world. The consent route writes the local record first (so an AWS outage can
never block a withdrawal), then deletes remotely, and reports honestly if that second step
fails rather than claiming a clean success.

**Thresholds are starting points, not settled values.** `IVB_FACE_MATCH_THRESHOLD=95` and
`IVB_FACE_LIVENESS_THRESHOLD=80` must be tuned against real captures from the actual halls
before anyone's attendance depends on them, because the failure modes are not symmetric: a
false accept means somebody else earns your attendance; a false reject means you lose time
you actually earned while standing in the room.

**There is no mock provider, and a test asserts there never will be.** A face module that
returned a match without looking would be the single most dangerous file in this repository —
every layer above it is built to trust its answer.

**Swapping vendors** is one file: satisfy `FaceProvider` in
[provider.ts](src/lib/verification/face/provider.ts) and add a name to `REGISTERED`.

How the check behaves once connected:

- It runs at **punch-in, resume and punch-out** — never on every heartbeat. Asking a student
  to hold their phone up every thirty seconds for seven hours is not verification; it is a
  reason to put the phone down. The occasion is derived server-side from whether an interval
  is open, never asked of the client.
- `/api/face/check` runs the provider and writes a row. The chain then asks only "is there a
  live PASS for this student and lecture?" — a fact about a row this server wrote, not a
  boolean a browser sent. The score is never returned to the caller; that would be handing
  them a dial to tune against.
- **Withdrawing consent is real.** It deactivates the stored template in the same
  transaction, and for a vendor that keeps its own copy, `deleteTemplate` is part of the
  interface for exactly that reason.
- A failed punch-out check is not a catastrophe: the session simply closes on its own at the
  last confirmed heartbeat, at most one grace window ago, and the message says so.

---

## Two refusals that keep the college in its own system

There is deliberately no "become admin" endpoint anywhere in this codebase. That makes an
accidental lockout unrecoverable, so `ivb_upsert_staff()` refuses the two changes that could
cause one:

- **`SELF_DEMOTE`** — you cannot remove your own administrator access or deactivate
  yourself. Ask a colleague.
- **`LAST_ADMIN`** — the last active administrator cannot be demoted or deactivated.

The two overlap almost entirely, and that is intentional: any caller is already an active
admin, so a *distinct* active-admin target implies there are two of them, which means
`LAST_ADMIN` is only reachable when actor = target. It is kept as a second line that would
still hold if a future path ever reached that function with a non-admin actor.

The Staff screen also warns when only one administrator is left, because that is the state
in which one lost password becomes everyone's problem.

**Credential resets show the new secret exactly once**, to be handed over in person. It is
stored only as a hash and is deliberately *not* written to the audit log — the log records
that a reset happened and who did it, which is the question actually asked afterwards.

`RESET_STUDENT_PIN` is a separate capability from `MANAGE_STUDENTS` for the same reason:
editing someone's surname and being able to sign in as them are different powers.

---

## What is not built yet

- **A face provider connection.** The AWS adapter is written; it needs an AWS account,
  credentials, and `IVB_FACE_PROVIDER=aws-rekognition`. The browser-side liveness component
  (AWS Amplify UI) is the remaining piece of that flow.
- **Hardening and deploy (Phase 8)** — the remaining rate-limit tests, 360px checks, and the
  Vercel deployment.

Nothing unimplemented returns a synthetic pass, and there is no client-supplied field
anywhere that could force one.
