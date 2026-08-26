import { cx, Data, Icon } from "@/components/ui";
import { STATUS_PRESENTATION, TONE_CLASSES, type AttendanceStatus, type StatusTone } from "@/lib/status";

/* ---------------------------------------------------------------------------
   Status pill
   --------------------------------------------------------------------------- */

export function StatusPill({
  status,
  className,
  showDot = true,
}: {
  status: AttendanceStatus;
  className?: string;
  showDot?: boolean;
}) {
  const presentation = STATUS_PRESENTATION[status];
  const tone = TONE_CLASSES[presentation.tone];

  return (
    <span
      className={cx(
        "inline-flex items-center gap-xs rounded-full border px-sm py-xs",
        "text-label-caps uppercase font-geist whitespace-nowrap",
        tone.bg,
        tone.border,
        tone.text,
        className,
      )}
    >
      {showDot && (
        <span className="relative flex h-2 w-2 shrink-0">
          {/* The pulse marks time actually accruing — never a decorative animation. */}
          {presentation.live && (
            <span className={cx("absolute inline-flex h-full w-full animate-ping rounded-full opacity-75", tone.dot)} />
          )}
          <span className={cx("relative inline-flex h-2 w-2 rounded-full", tone.dot)} />
        </span>
      )}
      {presentation.label}
    </span>
  );
}

export function TonePill({
  tone,
  label,
  className,
}: {
  tone: StatusTone;
  label: string;
  className?: string;
}) {
  const classes = TONE_CLASSES[tone];
  return (
    <span
      className={cx(
        "inline-flex items-center rounded-full border px-sm py-xs text-label-caps uppercase font-geist",
        classes.bg,
        classes.border,
        classes.text,
        className,
      )}
    >
      {label}
    </span>
  );
}

/* ---------------------------------------------------------------------------
   Progress ring — the primary instrument on the live session screen
   --------------------------------------------------------------------------- */

const RING_RADIUS = 46;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

export function ProgressRing({
  percentage,
  requiredPercentage,
  tone = "counting",
  size = 240,
  children,
}: {
  /** The server's number. This component never derives it from anything. */
  percentage: number;
  requiredPercentage: number;
  tone?: StatusTone;
  size?: number;
  children?: React.ReactNode;
}) {
  const clamped = Math.min(100, Math.max(0, percentage));
  const filled = (clamped / 100) * RING_CIRCUMFERENCE;
  const markerAngle = (Math.min(100, Math.max(0, requiredPercentage)) / 100) * 360 - 90;

  const strokeByTone: Record<StatusTone, string> = {
    counting: "var(--color-status-counting)",
    paused: "var(--color-status-paused)",
    break: "var(--color-status-break)",
    absent: "var(--color-status-absent)",
    idle: "var(--color-status-idle)",
  };

  return (
    <div className="relative flex items-center justify-center" style={{ width: size, height: size }}>
      <svg
        className="absolute inset-0 h-full w-full -rotate-90"
        viewBox="0 0 100 100"
        role="img"
        aria-label={`${clamped}% of the lecture verified, ${requiredPercentage}% required`}
      >
        <circle cx="50" cy="50" r={RING_RADIUS} fill="none" stroke="var(--color-surface-raised)" strokeWidth="4" />
        <circle
          cx="50"
          cy="50"
          r={RING_RADIUS}
          fill="none"
          stroke={strokeByTone[tone]}
          strokeWidth="4"
          strokeLinecap="butt"
          strokeDasharray={`${filled} ${RING_CIRCUMFERENCE}`}
          style={{ transition: "stroke-dasharray 600ms ease-out, stroke 200ms linear" }}
        />
        {/* The threshold tick. A student should be able to see how far away PRESENT is. */}
        <line
          x1={50 + (RING_RADIUS - 5) * Math.cos((markerAngle * Math.PI) / 180)}
          y1={50 + (RING_RADIUS - 5) * Math.sin((markerAngle * Math.PI) / 180)}
          x2={50 + (RING_RADIUS + 5) * Math.cos((markerAngle * Math.PI) / 180)}
          y2={50 + (RING_RADIUS + 5) * Math.sin((markerAngle * Math.PI) / 180)}
          stroke="var(--color-outline)"
          strokeWidth="1.5"
        />
      </svg>
      <div className="relative flex flex-col items-center">{children}</div>
    </div>
  );
}

/* ---------------------------------------------------------------------------
   Progress bar
   --------------------------------------------------------------------------- */

export function ProgressBar({
  percentage,
  requiredPercentage,
  tone = "counting",
  className,
}: {
  percentage: number;
  requiredPercentage: number;
  tone?: StatusTone;
  className?: string;
}) {
  const clamped = Math.min(100, Math.max(0, percentage));
  const fillByTone: Record<StatusTone, string> = {
    counting: "bg-status-counting",
    paused: "bg-status-paused",
    break: "bg-status-break",
    absent: "bg-status-absent",
    idle: "bg-status-idle",
  };

  return (
    <div
      className={cx(
        "relative h-1.5 w-full overflow-hidden rounded-full border border-hairline bg-surface-dim",
        className,
      )}
      role="progressbar"
      aria-valuenow={clamped}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <div
        className={cx("h-full transition-[width] duration-700 ease-out", fillByTone[tone])}
        style={{ width: `${clamped}%` }}
      />
      <div
        className="absolute inset-y-0 z-10 w-[2px] bg-outline"
        style={{ left: `${Math.min(100, Math.max(0, requiredPercentage))}%` }}
        aria-hidden="true"
      />
    </div>
  );
}

/* ---------------------------------------------------------------------------
   Lecture timeline
   --------------------------------------------------------------------------- */

export interface TimelineSegment {
  /** 0..1 across the lecture window. */
  start: number;
  end: number;
  kind: "verified" | "lunch";
}

/**
 * The horizontal band under the ring: where in the day time was actually earned.
 *
 * Lunch is hatched rather than coloured as a gap, because a gap reads as something the
 * student lost. Lunch is not lost — it is excluded from both sides of the fraction.
 */
export function LectureTimeline({
  segments,
  nowFraction,
  labels,
}: {
  segments: TimelineSegment[];
  /** Where "now" sits in the window, or null once the lecture is over. */
  nowFraction: number | null;
  labels: string[];
}) {
  return (
    <div className="flex flex-col gap-sm">
      <div className="flex items-center justify-between px-xs">
        {labels.map((label) => (
          <Data key={label} className="text-label-caps text-on-surface-variant">
            {label}
          </Data>
        ))}
      </div>

      <div className="relative h-6 w-full overflow-hidden rounded-sm border border-hairline bg-surface-raised">
        {segments.map((segment, index) => (
          <div
            key={`${segment.kind}-${index}`}
            className={cx(
              "absolute inset-y-0",
              segment.kind === "verified" ? "bg-status-counting" : "hatch-break",
            )}
            style={{
              left: `${segment.start * 100}%`,
              width: `${Math.max(0, segment.end - segment.start) * 100}%`,
            }}
            title={segment.kind === "verified" ? "Verified presence" : "Lunch — excluded"}
          />
        ))}

        {nowFraction !== null && (
          <div
            className="absolute inset-y-0 w-[2px] bg-on-surface"
            style={{ left: `${nowFraction * 100}%` }}
            aria-hidden="true"
          />
        )}
      </div>

      <div className="flex items-center gap-md">
        <span className="flex items-center gap-xs text-label-caps uppercase text-on-surface-variant">
          <span className="h-2 w-3 rounded-[2px] bg-status-counting" /> Verified
        </span>
        <span className="flex items-center gap-xs text-label-caps uppercase text-on-surface-variant">
          <span className="hatch-break h-2 w-3 rounded-[2px]" /> Lunch, excluded
        </span>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------------------
   Verification chain panel
   --------------------------------------------------------------------------- */

export function VerificationRow({
  label,
  status,
  detail,
}: {
  label: string;
  status: "PASS" | "FAIL" | "NOT_ENABLED";
  detail: string;
}) {
  const visual =
    status === "PASS"
      ? { dot: "bg-status-counting", text: "text-status-counting", word: "Verified" }
      : status === "FAIL"
        ? { dot: "bg-status-paused", text: "text-status-paused", word: "Failed" }
        : { dot: "border border-outline", text: "text-on-surface-variant", word: "Not enabled" };

  return (
    <div className="flex items-start justify-between gap-md border-b border-hairline px-md py-sm last:border-b-0">
      <div className="flex items-start gap-sm">
        <span className={cx("mt-1.5 h-2 w-2 shrink-0 rounded-full", visual.dot)} />
        <div className="flex flex-col gap-xs">
          <span className="text-body-md text-on-surface">{label}</span>
          <span className="text-body-md text-on-surface-variant">{detail}</span>
        </div>
      </div>
      <span className={cx("shrink-0 text-body-md", visual.text)}>{visual.word}</span>
    </div>
  );
}

export function KeepScreenOpenNotice() {
  return (
    <p className="flex items-start gap-sm text-body-md text-on-surface-variant">
      <Icon name="phonelink_ring" size={16} className="mt-0.5 shrink-0" />
      <span>
        Keep this screen open. Phone browsers pause background tabs, so a locked phone stops
        earning time — and time the server has not confirmed does not count.
      </span>
    </p>
  );
}
