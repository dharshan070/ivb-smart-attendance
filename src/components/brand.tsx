import { cx } from "@/components/ui";

/**
 * The IVB mark.
 *
 * Built in CSS rather than shipped as an image, for two reasons: the supplied designs
 * reference the logo from a Google CDN URL that will rot, and the design system describes
 * the mark procedurally — "uppercase in #4ED1CB, with a distinct horizontal cut through
 * the centre of the letterforms, creating a scanned or digital aesthetic".
 */
export function Wordmark({
  size = "md",
  className,
}: {
  size?: "sm" | "md" | "lg";
  className?: string;
}) {
  const sizes = {
    sm: { text: "text-[20px]", tracking: "-0.04em" },
    md: { text: "text-[32px]", tracking: "-0.05em" },
    lg: { text: "text-[56px]", tracking: "-0.05em" },
  } as const;

  return (
    <span
      className={cx("relative inline-block select-none font-geist font-medium text-primary", sizes[size].text, className)}
      style={{ letterSpacing: sizes[size].tracking, lineHeight: 1 }}
      aria-label="IVB"
    >
      IVB
      {/* The scan line: a hairline of background colour cut across the letterforms. */}
      <span
        className="absolute inset-x-0 top-1/2 h-[1.5px] -translate-y-1/2 bg-background"
        aria-hidden="true"
      />
    </span>
  );
}

export function BrandLockup({ tagline }: { tagline?: string }) {
  return (
    <div className="flex flex-col items-start gap-sm">
      <Wordmark size="lg" />
      <h1 className="text-headline-md font-geist text-on-surface">IVB Smart Attendance</h1>
      {tagline && <p className="text-body-md text-on-surface-variant">{tagline}</p>}
    </div>
  );
}
