"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { Wordmark } from "@/components/brand";
import { cx, Icon } from "@/components/ui";
import { grantedAdminScreens } from "@/lib/auth/capabilities";

export interface NavItem {
  href: string;
  label: string;
  icon: string;
  /** Omitted means built. `false` renders a disabled row rather than a link to a 404. */
  built?: boolean;
}

/**
 * The staff sidebar.
 *
 * The "Admin tools" group is built from the capability list the server returned for THIS
 * request. It contains only the screens the person actually holds — no greyed-out teasers
 * for the rest, because a disabled row still advertises what exists and invites a request
 * to be given it.
 *
 * Rendering is all this does. Each screen behind these links re-checks the capability
 * server-side; hiding a link has never been an access control.
 *
 * ON PHONES it is a drawer, not a column. A fixed 256px sidebar on a 360px screen leaves
 * 104px for the page — which is what this was doing to every staff screen, admin and
 * faculty alike, until Phase 8 measured it. Students never saw this: their shell was built
 * mobile-first from the start. Staff got the desktop one and nobody had opened it on a
 * phone.
 */
export function SideNav({
  items,
  capabilities,
  baseRole,
  profile,
}: {
  items: NavItem[];
  capabilities: string[];
  baseRole: "faculty" | "admin";
  profile: { full_name: string; email: string; department: string | null };
}) {
  const pathname = usePathname();
  const router = useRouter();
  const adminScreens = grantedAdminScreens(capabilities);
  const [open, setOpen] = useState(false);

  // Escape closes it, like every other overlay a person has used.
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  // A base-role admin's own dashboard IS the admin dashboard; they do not get a second
  // "Admin tools" heading listing what they already have in front of them.
  const showAdminGroup = baseRole === "faculty" && adminScreens.length > 0;

  async function logout() {
    await fetch("/api/auth/logout", { method: "POST" });
    router.replace("/login");
    router.refresh();
  }

  return (
    <>
      {/* The phone header. Hidden from lg up, where the column is always there. */}
      <header className="sticky top-0 z-40 flex h-16 w-full shrink-0 items-center gap-sm border-b border-hairline bg-background px-md lg:hidden">
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label="Open the menu"
          aria-expanded={open}
          aria-controls="staff-nav"
          className="flex h-10 w-10 items-center justify-center rounded-control border border-hairline text-on-surface-variant transition-colors hover:border-primary hover:text-primary"
        >
          <Icon name="menu" size={22} />
        </button>
        <Wordmark size="sm" />
      </header>

      {/* Tapping away closes it. Rendered only while open so it never eats a desktop click. */}
      {open && (
        <button
          type="button"
          aria-label="Close the menu"
          onClick={() => setOpen(false)}
          className="fixed inset-0 z-40 bg-background/70 lg:hidden"
        />
      )}

      <nav
        id="staff-nav"
        className={cx(
          "fixed inset-y-0 left-0 z-50 flex w-64 shrink-0 flex-col gap-xs border-r border-hairline bg-surface-container-low py-md transition-transform duration-200",
          // From lg up it is an ordinary column again, and the transform is irrelevant.
          "lg:static lg:h-dvh lg:translate-x-0",
          open ? "translate-x-0" : "-translate-x-full",
        )}
      >
      <div className="px-margin pb-md">
        <Wordmark size="md" />
        <span className="mt-1 block text-body-md text-on-surface-variant">Smart Attendance</span>
      </div>

      <div className="flex flex-1 flex-col gap-1 overflow-y-auto">
        {items.map((item) =>
          item.built === false ? (
            <NotBuiltYet key={item.href} label={item.label} icon={item.icon} />
          ) : (
            <NavLink key={item.href} item={item} active={isActive(pathname, item.href)} onNavigate={() => setOpen(false)} />
          ),
        )}

        {showAdminGroup && (
          <>
            <div className="mx-margin my-2 h-px bg-hairline" />
            <div className="px-margin py-2">
              <span className="text-label-caps uppercase text-on-surface-variant">Admin tools</span>
            </div>
            {adminScreens.map((screen) =>
              screen.built ? (
                <NavLink
                  key={screen.href}
                  item={{ href: screen.href, label: screen.label, icon: screen.icon }}
                  active={isActive(pathname, screen.href)}
                  onNavigate={() => setOpen(false)}
                />
              ) : (
                <NotBuiltYet key={screen.href} label={screen.label} icon={screen.icon} />
              ),
            )}
          </>
        )}
      </div>

      <div className="mt-auto border-t border-hairline pt-sm">
        <button
          type="button"
          onClick={logout}
          className="flex w-full items-center gap-3 px-margin py-2 text-on-surface-variant transition-colors hover:bg-surface-raised hover:text-on-surface"
        >
          <Icon name="logout" size={20} />
          <span className="text-label-caps uppercase">Sign out</span>
        </button>

        <div className="flex items-center gap-3 bg-surface-container px-margin py-3">
          <Avatar name={profile.full_name} />
          <div className="min-w-0">
            <span className="block truncate text-label-caps leading-tight text-on-surface">
              {profile.full_name}
            </span>
            <span className="block truncate text-label-caps uppercase text-on-surface-variant opacity-70">
              {baseRole === "admin" ? "Administrator" : (profile.department ?? "Faculty")}
            </span>
          </div>
        </div>
      </div>
      </nav>
    </>
  );
}

function isActive(pathname: string, href: string): boolean {
  if (href === "/faculty" || href === "/admin") return pathname === href;
  return pathname === href || pathname.startsWith(`${href}/`);
}

/**
 * A capability that is genuinely held, whose screen does not exist yet.
 *
 * Shown rather than hidden, because the person really was granted it — and disabled rather
 * than linked, because a link to a 404 is a worse lie than an honest "not built yet".
 */
function NotBuiltYet({ label, icon }: { label: string; icon: string }) {
  return (
    <span
      className="flex cursor-not-allowed items-center gap-3 px-margin py-2 text-outline"
      title={`${label} is not built yet. You hold the permission; the screen is still to come.`}
    >
      <Icon name={icon} size={20} />
      <span className="text-label-caps uppercase">{label}</span>
      <span className="ml-auto text-label-caps uppercase text-outline-variant">soon</span>
    </span>
  );
}

function NavLink({
  item,
  active,
  onNavigate,
}: {
  item: NavItem;
  active: boolean;
  onNavigate?: () => void;
}) {
  return (
    <Link
      href={item.href}
      // Tapping a link inside the drawer navigates; leaving the drawer covering the page it
      // just opened would make every staff screen feel broken on a phone. Done here, on the
      // event, rather than in an effect watching the pathname.
      onClick={onNavigate}
      className={cx(
        "flex items-center gap-3 px-margin py-2 transition-colors duration-150",
        active
          ? "border-l-4 border-primary bg-surface-raised pl-[calc(var(--spacing-margin)-4px)] text-primary"
          : "text-on-surface-variant hover:bg-surface-raised hover:text-on-surface",
      )}
    >
      <Icon name={item.icon} size={20} filled={active} />
      <span className="text-label-caps uppercase">{item.label}</span>
    </Link>
  );
}

/**
 * Initials rather than a photo. The supplied designs used stock avatars from a CDN; the
 * design system's own rule is "no stock photography", and a real product has no portrait
 * of most staff anyway.
 */
function Avatar({ name }: { name: string }) {
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");

  return (
    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-hairline bg-surface text-label-caps text-primary">
      {initials}
    </span>
  );
}
