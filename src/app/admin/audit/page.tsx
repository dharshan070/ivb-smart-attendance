import Link from "next/link";
import type { Metadata } from "next";

import { Card, CardBody, CardHeader, Data, EmptyState, cx } from "@/components/ui";
import { requireCapabilityPage } from "@/lib/auth/context";
import { CAPABILITIES } from "@/lib/auth/capabilities";
import { serviceClient } from "@/lib/supabase/service";
import { rpc, type AuditEntry } from "@/lib/supabase/rpc";
import { formatTimestamp } from "@/lib/time";

export const metadata: Metadata = { title: "Audit log · IVB Smart Attendance" };
export const dynamic = "force-dynamic";

const PAGE_SIZE = 100;

/**
 * Actions worth flagging visually. These are the ones that change who can do what, or that
 * touch a student's ability to prove they were somewhere — the entries someone is actually
 * scrolling this page to find.
 */
const NOTABLE = new Set([
  "CAPABILITY_GRANTED",
  "CAPABILITY_REVOKED",
  "STAFF_CREATED",
  "STAFF_UPDATED",
  "STAFF_CREDENTIAL_RESET",
  "STAFF_CREDENTIAL_AND_2FA_RESET",
  "STUDENT_PIN_RESET",
  "LECTURE_STOPPED",
  "FACE_TEMPLATE_DELETION_INCOMPLETE",
]);

export default async function AuditPage({ searchParams }: PageProps<"/admin/audit">) {
  const staff = await requireCapabilityPage(CAPABILITIES.VIEW_AUDIT_LOGS);
  const params = await searchParams;

  const action = typeof params.action === "string" && params.action !== "" ? params.action : null;
  const page = Math.max(0, Number(typeof params.page === "string" ? params.page : 0) || 0);

  const result = await rpc(serviceClient(), "ivb_audit_log", {
    p_actor_id: staff.facultyId,
    p_action: action,
    p_limit: PAGE_SIZE,
    p_offset: page * PAGE_SIZE,
  });

  const entries = result.entries ?? [];
  const total = result.total ?? 0;
  const actions = (result.actions ?? []).sort();
  const hasMore = (page + 1) * PAGE_SIZE < total;

  return (
    <>
      <header className="flex flex-col gap-xs">
        <h1 className="text-headline-lg font-geist text-on-surface">Audit log</h1>
        <p className="max-w-2xl text-body-md text-on-surface-variant">
          Append-only. Every administrative change is a new entry — nothing here is edited and
          nothing is removed, which is what makes it worth reading six weeks after the argument
          started.
        </p>
      </header>

      {actions.length > 0 && (
        <nav className="flex flex-wrap gap-sm">
          <Chip href="/admin/audit" label="Everything" active={action === null} />
          {actions.map((name) => (
            <Chip
              key={name}
              href={`/admin/audit?action=${encodeURIComponent(name)}`}
              label={name.replaceAll("_", " ").toLowerCase()}
              active={action === name}
              notable={NOTABLE.has(name)}
            />
          ))}
        </nav>
      )}

      {entries.length === 0 ? (
        <EmptyState
          icon="receipt_long"
          title="Nothing recorded yet"
          body="Entries appear here as soon as anyone grants a permission, resets a credential, edits a record or stops a lecture."
        />
      ) : (
        <>
          <Card>
            <CardHeader>
              <span className="text-body-md text-on-surface">
                {action ? action.replaceAll("_", " ").toLowerCase() : "All entries"}
              </span>
              <Data className="text-label-caps uppercase text-on-surface-variant">
                {total} total
              </Data>
            </CardHeader>
            <CardBody className="p-0">
              <ul>
                {entries.map((entry) => (
                  <Entry key={entry.id} entry={entry} />
                ))}
              </ul>
            </CardBody>
          </Card>

          {(page > 0 || hasMore) && (
            <nav className="flex items-center justify-between gap-md">
              {page > 0 ? (
                <PageLink
                  href={pageHref(action, page - 1)}
                  label="Newer"
                />
              ) : (
                <span />
              )}
              <Data className="text-label-caps uppercase text-on-surface-variant">
                {page * PAGE_SIZE + 1}–{Math.min((page + 1) * PAGE_SIZE, total)} of {total}
              </Data>
              {hasMore ? <PageLink href={pageHref(action, page + 1)} label="Older" /> : <span />}
            </nav>
          )}
        </>
      )}
    </>
  );
}

function pageHref(action: string | null, page: number): string {
  const query = new URLSearchParams();
  if (action) query.set("action", action);
  if (page > 0) query.set("page", String(page));
  const suffix = query.toString();
  return suffix ? `/admin/audit?${suffix}` : "/admin/audit";
}

function Entry({ entry }: { entry: AuditEntry }) {
  const notable = NOTABLE.has(entry.action);
  const detail = describe(entry);

  return (
    <li
      className={cx(
        "flex flex-col gap-xs border-b border-hairline px-md py-sm last:border-b-0",
        notable && "border-l-2 border-l-status-paused",
      )}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-sm">
        <span className="flex flex-wrap items-baseline gap-sm">
          <span
            className={cx(
              "text-label-caps uppercase",
              notable ? "text-status-paused" : "text-primary",
            )}
          >
            {entry.action.replaceAll("_", " ").toLowerCase()}
          </span>
          <span className="text-body-md text-on-surface">{entry.actor_name}</span>
        </span>
        <Data className="text-label-caps text-on-surface-variant">
          {formatTimestamp(entry.occurred_at)}
        </Data>
      </div>

      {detail && <span className="text-body-md text-on-surface-variant">{detail}</span>}
    </li>
  );
}

/**
 * Turn the before/after payload into a sentence.
 *
 * A log that renders raw JSON is a log nobody reads, and a log nobody reads is not an audit
 * trail — it is a table that happens to have rows in it.
 */
function describe(entry: AuditEntry): string | null {
  const after = (entry.after ?? {}) as Record<string, unknown>;
  const before = (entry.before ?? {}) as Record<string, unknown>;

  switch (entry.action) {
    case "CAPABILITY_GRANTED":
      return `Granted ${String(after.capability ?? "a capability")}.`;
    case "CAPABILITY_REVOKED":
      return `Revoked ${String(after.capability ?? "a capability")}. It stopped applying on that person's next request.`;
    case "STUDENT_PIN_RESET":
      return `Issued a new PIN for ${String(after.roll_number ?? "a student")}. They must change it on first sign-in.`;
    case "STAFF_CREDENTIAL_RESET":
      return `Issued a temporary password for ${String(after.email ?? "a staff member")}.`;
    case "STAFF_CREDENTIAL_AND_2FA_RESET":
      return `Issued a temporary password for ${String(after.email ?? "a staff member")} and cleared their authenticator.`;
    case "STAFF_UPDATED":
      return before.base_role !== after.base_role
        ? `Role changed from ${String(before.base_role)} to ${String(after.base_role)}.`
        : before.status !== after.status
          ? `Status changed from ${String(before.status)} to ${String(after.status)}.`
          : `Details updated for ${String(after.email ?? "a staff member")}.`;
    case "STAFF_CREATED":
      return `Created ${String(after.email ?? "a staff account")} as ${String(after.base_role ?? "faculty")}.`;
    case "STUDENT_CREATED":
      return `Added ${String(after.roll_number ?? "")} ${String(after.full_name ?? "")}`.trim();
    case "LECTURE_STOPPED":
      return `Stopped the lecture and finalised ${String(after.sessions_finalised ?? 0)} record(s). The requirement shrank with it.`;
    case "LECTURE_STARTED":
      return "Started the lecture.";
    case "LECTURE_CREATED":
      return `Created "${String(after.title ?? "a lecture")}".`;
    case "NETWORK_ADDED":
      return `Added ${String(after.label ?? "a range")} (${String(after.cidr ?? "")}).`;
    case "NETWORK_ENABLED":
      return "Switched a campus range on.";
    case "NETWORK_DISABLED":
      return "Switched a campus range off.";
    case "FACE_CONSENT_GRANTED":
      return "Consented to facial verification.";
    case "FACE_CONSENT_WITHDRAWN":
      return `Withdrew consent. ${String(after.templates_deactivated ?? 0)} template(s) taken out of use.`;
    case "FACE_TEMPLATE_DELETION_INCOMPLETE":
      return `A face template could not be deleted at the provider (${String(after.failed_at_provider ?? 0)} failed). This needs following up — the withdrawal is honoured here but not yet at the provider.`;
    case "FACE_TEMPLATE_DELETED":
      return `Face template deleted at the provider.`;
    case "SECRET_CHANGED":
      return "Chose a new PIN or password.";
    case "TOTP_VERIFIED":
      return "Completed two-factor authentication.";
    case "TOTP_RECOVERY_CODE_USED":
      return "Signed in with a recovery code. That code is now spent.";
    default:
      return null;
  }
}

function Chip({
  href,
  label,
  active,
  notable = false,
}: {
  href: string;
  label: string;
  active: boolean;
  notable?: boolean;
}) {
  return (
    <Link
      href={href}
      className={cx(
        "rounded-full border px-md py-xs text-label-caps uppercase transition-colors",
        active
          ? "border-primary bg-primary/15 text-primary"
          : notable
            ? "border-status-paused/30 text-status-paused hover:bg-surface-raised"
            : "border-hairline text-on-surface-variant hover:bg-surface-raised",
      )}
    >
      {label}
    </Link>
  );
}

function PageLink({ href, label }: { href: string; label: string }) {
  return (
    <Link
      href={href}
      className="rounded-control border border-hairline px-md py-sm text-label-caps uppercase text-on-surface transition-colors hover:bg-surface-raised"
    >
      {label}
    </Link>
  );
}
