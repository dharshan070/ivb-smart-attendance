import type { ComponentPropsWithoutRef, ReactNode } from "react";

/**
 * IVB UI primitives.
 *
 * These encode the supplied design system's hard rules so that individual screens cannot
 * quietly break them:
 *   - Depth is tonal layering plus a 1px hairline. No shadows, no gradients, no blur.
 *   - Cards use a 12px radius, controls use 10px, status pills are fully rounded.
 *   - Every number a human reads is set in tabular lining numerals.
 */

export function cx(...values: Array<string | false | null | undefined>): string {
  return values.filter(Boolean).join(" ");
}

/* ---------------------------------------------------------------------------
   Icon
   --------------------------------------------------------------------------- */

export function Icon({
  name,
  filled = false,
  size = 20,
  className,
}: {
  name: string;
  filled?: boolean;
  size?: number;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={cx("material-symbols-outlined leading-none select-none", className)}
      style={{
        fontSize: `${size}px`,
        fontVariationSettings: `'FILL' ${filled ? 1 : 0}, 'wght' 400, 'opsz' ${size}`,
      }}
    >
      {name}
    </span>
  );
}

/* ---------------------------------------------------------------------------
   Buttons
   --------------------------------------------------------------------------- */

type ButtonVariant = "primary" | "ghost" | "danger";

export function Button({
  variant = "primary",
  className,
  children,
  ...props
}: ComponentPropsWithoutRef<"button"> & { variant?: ButtonVariant }) {
  const base =
    "inline-flex h-12 items-center justify-center gap-sm rounded-control px-md " +
    "text-label-caps uppercase font-geist transition-colors duration-200 " +
    "active:scale-[0.98] disabled:pointer-events-none disabled:opacity-40";

  const variants: Record<ButtonVariant, string> = {
    primary: "bg-primary text-on-primary hover:bg-primary-hover",
    ghost: "border border-hairline text-on-surface hover:bg-surface-raised",
    danger: "border border-status-absent/40 text-status-absent hover:bg-status-absent/10",
  };

  return (
    <button className={cx(base, variants[variant], className)} {...props}>
      {children}
    </button>
  );
}

/**
 * A control for a capability that exists in the architecture but is not implemented yet.
 *
 * Non-negotiable #9: an unimplemented check renders as a disabled, clearly-labelled
 * control — never as a synthetic pass and never as a button that silently does nothing.
 * The reason is required, so no one can ship a mystery greyed-out button.
 */
export function NotEnabledControl({ label, reason }: { label: string; reason: string }) {
  return (
    <div className="flex items-start gap-sm rounded-control border border-dashed border-hairline bg-surface px-md py-sm">
      <Icon name="lock" size={18} className="mt-0.5 text-outline" />
      <div className="flex flex-col gap-xs">
        <span className="text-label-caps uppercase text-outline">{label} · Not enabled</span>
        <span className="text-body-md text-on-surface-variant">{reason}</span>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------------------
   Surfaces
   --------------------------------------------------------------------------- */

export function Card({
  className,
  accent = false,
  children,
}: {
  className?: string;
  /** The 3px left accent the designs use to mark a live lecture. */
  accent?: boolean;
  children: ReactNode;
}) {
  return (
    <section
      className={cx(
        "relative overflow-hidden rounded-card border border-hairline bg-surface",
        className,
      )}
    >
      {accent && <div className="absolute inset-y-0 left-0 w-[3px] bg-primary" aria-hidden="true" />}
      <div className={accent ? "pl-[3px]" : undefined}>{children}</div>
    </section>
  );
}

export function CardHeader({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div
      className={cx(
        "flex items-center justify-between gap-sm border-b border-hairline bg-surface-raised px-md py-sm",
        className,
      )}
    >
      {children}
    </div>
  );
}

export function CardBody({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cx("p-md", className)}>{children}</div>;
}

/* ---------------------------------------------------------------------------
   Form controls
   --------------------------------------------------------------------------- */

export function Field({
  label,
  hint,
  htmlFor,
  children,
}: {
  label: string;
  hint?: ReactNode;
  htmlFor?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-sm">
      <label className="text-label-caps uppercase text-on-surface-variant font-geist" htmlFor={htmlFor}>
        {label}
      </label>
      {children}
      {hint && <p className="text-body-md text-on-surface-variant">{hint}</p>}
    </div>
  );
}

export function Input({ className, ...props }: ComponentPropsWithoutRef<"input">) {
  return (
    <input
      className={cx(
        "h-12 w-full rounded-control border border-hairline bg-background px-md",
        "text-body-lg text-on-surface placeholder:text-outline",
        "outline-none transition-colors duration-200 focus:border-primary",
        "disabled:opacity-50",
        className,
      )}
      {...props}
    />
  );
}

export function Select({ className, children, ...props }: ComponentPropsWithoutRef<"select">) {
  return (
    <select
      className={cx(
        "h-12 w-full rounded-control border border-hairline bg-background px-md",
        "text-body-lg text-on-surface outline-none transition-colors duration-200 focus:border-primary",
        className,
      )}
      {...props}
    >
      {children}
    </select>
  );
}

/**
 * The single error line on the login form. The copy is always the caller's: the login
 * route returns one identical message for every failure so that nothing here can leak
 * whether an account exists.
 */
export function FormError({ children }: { children: ReactNode }) {
  if (!children) return null;
  return (
    <p role="alert" className="flex items-center gap-sm text-body-md text-error">
      <Icon name="error" size={16} />
      {children}
    </p>
  );
}

/* ---------------------------------------------------------------------------
   Data display
   --------------------------------------------------------------------------- */

/** Any number a human reads. Tabular numerals are what make a register scannable. */
export function Data({ className, children }: { className?: string; children: ReactNode }) {
  return <span className={cx("font-mono tnum", className)}>{children}</span>;
}

export function StatLabel({ children }: { children: ReactNode }) {
  return (
    <span className="flex items-center gap-xs text-label-caps uppercase text-on-surface-variant font-geist">
      {children}
    </span>
  );
}

export function Divider({ className }: { className?: string }) {
  return <div className={cx("h-px w-full bg-hairline", className)} aria-hidden="true" />;
}

export function EmptyState({
  icon,
  title,
  body,
}: {
  icon: string;
  title: string;
  body: string;
}) {
  return (
    <div className="flex flex-col items-center gap-sm rounded-card border border-dashed border-hairline px-md py-xl text-center">
      <Icon name={icon} size={28} className="text-outline" />
      <p className="text-body-lg text-on-surface">{title}</p>
      {/* NOT max-w-sm. This design system defines --spacing-sm: 8px, and Tailwind v4
          resolves max-w-* against that scale — so max-w-sm was max-width: 8px and this
          paragraph rendered one character per line, 27 lines down a phone screen.
          A character measure says what is actually wanted: a readable line length. */}
      <p className="mx-auto w-full max-w-[46ch] text-body-md text-on-surface-variant">{body}</p>
    </div>
  );
}
