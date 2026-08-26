# Deploying IVB Smart Attendance

Everything here is a real step someone has to take. Nothing is automated away, because the
three things that matter — the secrets, the database, and the clock — are the three things
you do not want a script guessing at.

---

## 1. Before anything else

The application refuses to start without these. That is deliberate: a missing pepper or a
missing service key would otherwise surface as a confusing runtime failure halfway through
a lecture rather than as a clear refusal at boot.

| Variable | Where it comes from | If it is wrong |
| --- | --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase → Project Settings → API | Nothing works |
| `SUPABASE_SERVICE_ROLE_KEY` | Same page, `service_role`, click Reveal | Nothing works. **Never** give this a `NEXT_PUBLIC_` prefix |
| `IVB_HASH_PEPPER` | `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"` | Changing it resets rate-limit history. Harmless |
| `IVB_TOTP_ENC_KEY` | `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"` | **Changing it locks every admin out of their authenticator.** They must re-enrol |
| `IVB_FACE_PROVIDER` | `none`, or `aws-rekognition` | See section 5 |
| `IVB_ENABLE_DEV_TOOLS` | Leave unset in production | Gates the seed script |

Generate the pepper and the TOTP key **once**, and keep them. They are not rotatable
without consequences, and the consequence for the TOTP key is that every administrator has
to enrol again.

---

## 2. The database

The schema is already applied to the Supabase project — 26 versioned migrations. Two things
to know:

**This project shares a database with an unrelated application.** Its tables (`profiles`,
`skills`, `events`, `teams`, and so on) and its functions (`is_faculty`,
`is_event_participant`, `shares_team_with`) belong to something else. Never read, write, or
"tidy" them. `get_advisors` reports on both applications: the three SECURITY DEFINER
warnings and the leaked-password warning are the other application's, not this one's.

**The 14 `rls_enabled_no_policy` notices are intentional.** Every IVB table has RLS enabled
with no policies at all, and privileges revoked from `anon` and `authenticated`. There is no
Supabase JWT in this system, so a policy could never match; denying everything is stricter
than a policy that cannot fire. Do not "fix" them.

Pull the migrations into the repository once you have the service key:

```bash
npm run migrations:dump
```

---

## 3. The sweeper

A `pg_cron` job runs `ivb_sweep_stale_intervals()` every minute inside the database. It
closes intervals the server has stopped hearing from, and finalises sessions once a lecture
ends.

**You do not need a Vercel cron job**, and adding one would double up. Check it is alive:

```sql
select jobname, schedule, active from cron.job where jobname = 'ivb-sweep-stale-intervals';
```

The sweeper is for clean state and an honest live register. It is *not* load-bearing for
correctness — credit already stops at `last_heartbeat_at`, so a stale open interval could
never over-credit even if the job never ran.

---

## 4. Vercel

1. Import the repository.
2. Add every variable from section 1 under **Settings → Environment Variables**, scoped to
   Production (and Preview, if you want previews to work).
3. Deploy.

Then, before you trust it:

```bash
npm run build && npm run check:bundle
```

That reads the built client files and searches for the actual secret *values*. It also tells
you which secrets it could not check because they were unset — an unset secret is not a
checked secret. Put it in CI ahead of the deploy step.

### Two Vercel-specific notes

**The proxy runs on Node, not Edge.** It resolves session → principal → role → capabilities
against the database on every request, which the Edge runtime could not do. Next.js 16 runs
`proxy.ts` on Node unconditionally, so there is nothing to configure — but do not "optimise"
it back to Edge.

**Trust the forwarded address.** The campus network check reads the client IP from
`x-forwarded-for`, which Vercel's edge sets. If you ever put another proxy in front, make
sure it overwrites that header rather than appending to it. A proxy that passes a
client-supplied value through would let someone name their own address — the parser refuses
anything carrying a netmask, so the worst case is claiming a different single address, but
it is still worth getting right.

---

## 5. Facial verification

Off by default (`IVB_FACE_PROVIDER=none`). While it is off, a lecture that requires a face
check **fails closed** and the lecture form will not let anyone set the flag.

To turn it on you need an AWS account, and then:

```
IVB_FACE_PROVIDER=aws-rekognition
AWS_REGION=ap-south-1
AWS_ACCESS_KEY_ID=...          # prefer an instance role in production
AWS_SECRET_ACCESS_KEY=...
IVB_FACE_AWS_COLLECTION_ID=ivb-students
IVB_FACE_MATCH_THRESHOLD=95
IVB_FACE_LIVENESS_THRESHOLD=80
```

Keep the region in Mumbai unless you have decided otherwise deliberately — it is why this
vendor was chosen, and moving it moves students' biometric data out of the country.

**One piece is still missing:** the browser-side liveness widget. AWS's challenge flow needs
`@aws-amplify/ui-react-liveness` in the page to capture the video selfie. That has not been
installed, on purpose — it is a large client dependency for a feature that is currently
switched off and cannot be exercised without an AWS account, and shipping untestable weight
to a phone on college Wi-Fi is not free. Install it at the moment you have credentials.

Everything else in that flow already exists: consent with a revocable history, the check
ledger, the validity window, the server-side comparison, and `/api/face/session` and
`/api/face/check`.

**Before you trust it with anyone's attendance**, tune the two thresholds against real
captures from the actual lecture halls. The failure modes are not symmetric: a false accept
means somebody else earns your attendance; a false reject means you lose time you earned
while standing in the room. Only one of those shows up in the data.

---

## 6. The first administrator

Created by the seed script in development. In production, create them once by hand:

```sql
insert into public.faculty (full_name, email, staff_code, base_role, status)
values ('Your Name', 'you@college.edu', 'FAC-000', 'admin', 'active');
```

Then issue their password. There is deliberately **no endpoint anywhere in this codebase
that can promote an account to admin**, so this row and the credential below are the only
way in.

Generate a hash with the project's own function so the format matches:

```bash
node --input-type=module -e "
import { hashSecret } from './src/lib/crypto.ts';
console.log(await hashSecret('a-long-password-you-choose'));
"
```

```sql
insert into public.auth_credentials (principal_type, principal_id, secret_type, secret_hash, must_reset)
select 'faculty', id, 'PASSWORD', '<the hash>', true
  from public.faculty where email = 'you@college.edu';
```

They will be forced to choose their own password, then forced through TOTP enrolment, before
they can reach the dashboard. Save the recovery codes shown at enrolment — they appear once.

**Create a second administrator immediately.** The system refuses to demote or deactivate the
last one, precisely because there is no way back in; but it cannot protect you from a single
admin losing their phone and their recovery codes at the same time.

---

## 7. What to check after deploying

| | |
| --- | --- |
| All three roles sign in from `/login` | No role picker, and each lands on their own dashboard |
| A wrong PIN, a missing roll number, and an inactive account | All say exactly `Invalid credentials.` |
| An admin cannot reach `/admin` on a password alone | 2FA is demanded first |
| A student navigating to `/admin` | Refused, with no page markup and no data in the response |
| Revoke a capability from a teacher | Their next request is refused — no re-login |
| `npm run check:bundle` | Passes |
| `get_advisors` | No IVB finding above INFO |

`scripts/e2e.ts` drives most of that automatically against a running server:

```bash
npm run e2e
```
