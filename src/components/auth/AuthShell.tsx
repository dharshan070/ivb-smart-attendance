import type { ReactNode } from "react";

import { BrandLockup } from "@/components/brand";

/**
 * The frame around every unauthenticated step: sign in, set a secret, enter a code.
 *
 * The two supplied design packs each drew their own sign-in screen — a mobile stack in
 * Precision Terminal, a 40/60 split panel in Deep Space Precision — but the spec allows
 * exactly ONE login route for all three roles. The fields are identical in both, so this
 * is one component that reflows: stacked below `lg`, split panel above it. Nobody gets a
 * different login page, and nobody has to declare who they are to reach it.
 */
export function AuthShell({
  title,
  subtitle,
  children,
  footnote,
}: {
  title: string;
  subtitle?: string;
  children: ReactNode;
  footnote?: ReactNode;
}) {
  return (
    <div className="flex min-h-dvh flex-col lg:flex-row">
      {/* Brand panel.
          `overflow-hidden` is load-bearing: the glow below is a decorative circle, and a
          decoration must never be able to push the page sideways on a narrow phone. */}
      <aside className="relative flex shrink-0 flex-col justify-center overflow-hidden px-lg py-xl lg:w-2/5 lg:px-xl">
        <div className="radial-glow pointer-events-none absolute left-1/2 top-1/2 h-[min(420px,90vw)] w-[min(420px,90vw)] -translate-x-1/2 -translate-y-1/2 rounded-full" />
        <div className="relative">
          <BrandLockup tagline="Attendance earned, not announced." />
        </div>
      </aside>

      {/* Form panel */}
      <main className="flex flex-1 flex-col justify-center border-hairline bg-surface px-lg py-xl lg:border-l lg:px-xl">
        <div className="mx-auto flex w-full max-w-[380px] flex-col gap-xl">
          <header className="flex flex-col gap-xs">
            <h2 className="text-headline-md font-geist text-on-surface">{title}</h2>
            {subtitle && <p className="text-body-md text-on-surface-variant">{subtitle}</p>}
          </header>

          {children}
        </div>

        <footer className="mx-auto mt-xl w-full max-w-[380px]">
          {footnote ?? (
            <p className="text-label-caps uppercase tracking-wider text-outline-variant">
              Attendance is counted by the server, not your device.
            </p>
          )}
        </footer>
      </main>
    </div>
  );
}
