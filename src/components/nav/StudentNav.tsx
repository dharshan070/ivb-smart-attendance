"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";

import { Wordmark } from "@/components/brand";
import { cx, Icon } from "@/components/ui";

/**
 * The student shell: a top bar and a bottom navigation, mobile-first.
 *
 * The supplied design included a "Check-in" tab with a QR-scanner icon. There is no QR
 * check-in anywhere in this system — attendance is earned as verified time, not scanned —
 * so shipping that tab would have been a button that either did nothing or implied a
 * feature that does not exist. It is replaced by "Session", which opens the live session
 * the student is actually in.
 */
const ITEMS = [
  { href: "/student", label: "Home", icon: "dashboard" },
  { href: "/student/session", label: "Session", icon: "timer" },
  { href: "/student/history", label: "History", icon: "receipt_long" },
  { href: "/student/profile", label: "Profile", icon: "person" },
] as const;

export function StudentTopBar({ name }: { name: string }) {
  const router = useRouter();

  async function logout() {
    await fetch("/api/auth/logout", { method: "POST" });
    router.replace("/login");
    router.refresh();
  }

  return (
    <header className="sticky top-0 z-40 flex h-16 w-full items-center justify-between border-b border-hairline bg-background px-md">
      <Wordmark size="sm" />
      <div className="flex items-center gap-sm">
        <span className="hidden text-body-md text-on-surface-variant sm:block">{name}</span>
        <button
          type="button"
          onClick={logout}
          aria-label="Sign out"
          className="flex h-11 w-11 items-center justify-center rounded-full border border-hairline text-on-surface-variant transition-colors hover:border-primary hover:text-primary"
        >
          <Icon name="logout" size={18} />
        </button>
      </div>
    </header>
  );
}

export function StudentBottomNav({ showWifiTrial = false }: { showWifiTrial?: boolean }) {
  const pathname = usePathname();
  const items = showWifiTrial ? [...ITEMS, { href: "/student/wifi-trial", label: "Wi-Fi trial", icon: "wifi_find" }] : ITEMS;

  return (
    <nav className="fixed bottom-0 left-0 z-50 flex w-full items-center justify-around border-t border-hairline bg-surface-container px-md pb-md pt-sm">
      {items.map((item) => {
        const active = pathname === item.href;
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={active ? "page" : undefined}
            className={cx(
              "flex flex-1 flex-col items-center justify-center rounded-lg px-sm py-sm transition-transform duration-150 active:scale-95",
              active
                ? "bg-secondary-container text-on-secondary"
                : "text-on-surface-variant hover:bg-surface-bright",
            )}
          >
            <Icon name={item.icon} size={22} filled={active} className="mb-1" />
            <span className="text-label-caps">{item.label}</span>
          </Link>
        );
      })}
    </nav>
  );
}
