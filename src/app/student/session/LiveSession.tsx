"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import Link from "next/link";

import { CameraCapture, type CapturedFrames } from "@/components/face/CameraCapture";
import { startNativeHeartbeat, stopNativeHeartbeat } from "@/lib/native/bridge";
import { Button, Card, CardBody, CardHeader, Data, Icon, StatLabel, cx } from "@/components/ui";
import {
  KeepScreenOpenNotice,
  LectureTimeline,
  ProgressRing,
  StatusPill,
  VerificationRow,
  type TimelineSegment,
} from "@/components/ui/progress";
import {
  describePause,
  METHOD_PRESENTATION,
  STATUS_PRESENTATION,
  TONE_CLASSES,
  type AttendanceStatus,
  type VerificationMethod,
} from "@/lib/status";
import { formatDuration, formatTime, formatTimeRange, fractionOfWindow } from "@/lib/time";

/* ---------------------------------------------------------------------------
   The shapes the server sends. Nothing here is ever constructed on the client.
   --------------------------------------------------------------------------- */

export interface SessionLecture {
  id: string;
  title: string;
  faculty_name: string | null;
  start_at: string;
  end_at: string;
  effective_end: string;
  lunch_start_at: string | null;
  lunch_end_at: string | null;
  attendance_threshold: number;
  status: string;
  countable_total_seconds: number;
  required_seconds: number;
  require_network_verification: boolean;
  require_face_verification: boolean;
  attendance_source: "CLIENT" | "NETWORK";
}

export interface VerificationResult {
  method: VerificationMethod;
  status: "PASS" | "FAIL" | "NOT_ENABLED";
  reason?: string;
}

export interface AttendancePayload {
  attendance_session_id: string;
  status: AttendanceStatus;
  verified_seconds: number;
  countable_total_seconds: number;
  percentage: number;
  required_seconds: number;
  remaining_seconds: number;
  threshold_reached: boolean;
  result: "PRESENT" | "ABSENT" | null;
  is_final: boolean;
  server_time: string;
  interval_open: boolean;
  last_heartbeat_at: string | null;
  pause_reason: string | null;
  intervals: Array<{ start_time: string; effective_end: string }>;
  verification?: VerificationResult[];
  attendance_source?: "CLIENT" | "NETWORK";
}

const HEARTBEAT_PERIOD_MS = 30_000;

/**
 * The one refusal a camera can clear.
 *
 * Everything else in the FACE family needs a different action and must NOT open a camera:
 * FACE_NOT_REGISTERED and FACE_NO_CONSENT are settled on the profile screen, and
 * FACE_NOT_CONFIGURED is nobody's fault but ours. Showing a Verify button for those would
 * have a student photograph themselves repeatedly against a check that cannot pass.
 */
const CAMERA_CLEARS = "FACE_CHECK_REQUIRED";

type FaceOccasion = "PUNCH_IN" | "RESUME" | "PUNCH_OUT";

/** Reasons the student fixes on their profile, not here. */
const PROFILE_FIXES = new Set(["FACE_NOT_REGISTERED", "FACE_NO_CONSENT"]);

/**
 * The live session screen.
 *
 * THE ONE RULE THIS COMPONENT EXISTS TO OBEY: every number on this screen came from a
 * server response. There is no setInterval here that adds seconds, no optimistic
 * increment, and no arithmetic on a duration anywhere in this file.
 *
 * The bar and ring animate between beats — but only as a CSS transition from the previous
 * SERVER value to the new SERVER value. They tween; they never extrapolate. A student who
 * stares at this screen through a dead network watches it sit exactly still, which is the
 * truth: unverified time is worth nothing.
 */
export function LiveSession({
  lecture,
  initialPayload,
  initialVerification,
}: {
  lecture: SessionLecture;
  initialPayload: AttendancePayload | null;
  initialVerification: VerificationResult[];
}) {
  const [payload, setPayload] = useState<AttendancePayload | null>(initialPayload);
  const [verification, setVerification] = useState<VerificationResult[]>(initialVerification);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [offline, setOffline] = useState(false);

  /**
   * Why the last join or leave was refused, and WHICH action it was.
   *
   * The occasion is recorded rather than reconstructed. Deriving it afterwards from
   * interval_open gets punch-out and resume the wrong way round in exactly the case that
   * matters — a student trying to leave a lecture they are still counted in.
   */
  const [blocked, setBlocked] = useState<{ reason: string; occasion: FaceOccasion } | null>(null);
  const [faceBusy, setFaceBusy] = useState(false);
  const [faceError, setFaceError] = useState<string | null>(null);

  // Mirrored into a ref so the heartbeat loop and the unload beacon can read "have they
  // joined?" without either being torn down and rebuilt on every state change. Synced in an
  // effect rather than during render — a ref written mid-render is a stale read waiting to
  // happen.
  const joinedRef = useRef(Boolean(initialPayload));
  useEffect(() => {
    joinedRef.current = Boolean(payload);
  }, [payload]);

  const apply = useCallback((body: AttendancePayload & { verification?: VerificationResult[] }) => {
    setPayload(body);
    if (body.verification) setVerification(body.verification);
    setOffline(false);
    setError(null);
    // Anything the server has now accepted supersedes the last refusal.
    setBlocked(null);
    setFaceError(null);
  }, []);

  const refreshNetworkStatus = useCallback(async () => {
    try {
      const response = await fetch(`/api/attendance/status?lecture_id=${lecture.id}`, { cache: "no-store" });
      if (!response.ok) {
        setOffline(true);
        return;
      }
      const body = await response.json() as AttendancePayload & { network_presence?: string };
      if (body.network_presence === "WAITING") {
        setOffline(false);
        return;
      }
      apply(body);
    } catch {
      setOffline(true);
    }
  }, [lecture.id, apply]);

  /* ---- Heartbeat -------------------------------------------------------- */

  const beat = useCallback(async () => {
    if (!joinedRef.current) return;

    try {
      const response = await fetch("/api/attendance/heartbeat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // The device clock is sent for AUDIT ONLY. The server records a skew event and
        // ignores the value; a phone five hours out earns exactly what a correct one earns.
        body: JSON.stringify({ lecture_id: lecture.id, client_clock: new Date().toISOString() }),
        keepalive: true,
      });

      if (!response.ok) {
        setOffline(true);
        return;
      }
      apply((await response.json()) as AttendancePayload);
    } catch {
      // The bar simply stops moving. That is the honest rendering of a lost connection:
      // time the server has not confirmed is not time the student has earned.
      setOffline(true);
    }
  }, [lecture.id, apply]);

  useEffect(() => {
    if (lecture.attendance_source === "NETWORK") return;
    if (!payload || payload.is_final) return;

    const timer = setInterval(() => void beat(), HEARTBEAT_PERIOD_MS);
    return () => clearInterval(timer);
  }, [payload, beat, lecture.attendance_source]);

  useEffect(() => {
    if (lecture.attendance_source !== "NETWORK") return;
    const initialTimer = window.setTimeout(() => void refreshNetworkStatus(), 0);
    const timer = setInterval(() => void refreshNetworkStatus(), 15_000);
    return () => { window.clearTimeout(initialTimer); clearInterval(timer); };
  }, [lecture.attendance_source, refreshNetworkStatus]);

  /* ---- Reconnect, and a final beat on the way out ----------------------- */

  useEffect(() => {
    function onVisibility() {
      if (document.visibilityState === "visible") {
        // Re-read the authoritative state. /status mutates nothing, so this is safe to
        // call on every return to the tab.
        void (async () => {
          try {
            if (lecture.attendance_source === "NETWORK") {
              await refreshNetworkStatus();
            } else {
              const response = await fetch(`/api/attendance/status?lecture_id=${lecture.id}`);
              if (response.ok) apply((await response.json()) as AttendancePayload);
            }
          } catch {
            setOffline(true);
          }
        })();
        return;
      }

      // Going away: get one last beat out. sendBeacon survives the page being backgrounded
      // or closed, which a normal fetch does not.
      if (lecture.attendance_source !== "NETWORK" && joinedRef.current) {
        navigator.sendBeacon?.(
          "/api/attendance/heartbeat",
          new Blob([JSON.stringify({ lecture_id: lecture.id })], { type: "application/json" }),
        );
      }
    }

    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [lecture.id, lecture.attendance_source, apply, refreshNetworkStatus]);

  /* ---- Screen wake lock -------------------------------------------------- */

  useEffect(() => {
    if (!payload || payload.is_final) return;

    let sentinel: WakeLockSentinel | null = null;
    let released = false;

    async function acquire() {
      try {
        sentinel = (await navigator.wakeLock?.request("screen")) ?? null;
      } catch {
        // Unsupported, or refused because the battery is low. Not an error worth showing:
        // the "keep this screen open" notice below already tells the student what to do,
        // and it is shown whether or not the lock was granted.
      }
    }

    void acquire();

    // The lock is dropped whenever the tab is hidden; take it again on return.
    function onVisibility() {
      if (document.visibilityState === "visible" && !released) void acquire();
    }
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      released = true;
      document.removeEventListener("visibilitychange", onVisibility);
      void sentinel?.release().catch(() => {});
    };
  }, [payload]);

  /* ---- Native background heartbeat (Android shell only) ------------------ */

  /**
   * Hand the heartbeat to the native foreground service while this session is live.
   *
   * IN A BROWSER THIS ENTIRE EFFECT IS INERT. Both calls resolve to no-ops off the Android
   * shell, so the web keeps exactly the behaviour it has today: the interval above, the wake
   * lock below, and a notice telling students a locked phone stops earning time.
   *
   * Inside the shell it is the difference the whole native layer exists to make — the service
   * keeps beating when the screen locks and this WebView is frozen. It does not replace the
   * loop above: while the app is in the foreground both are running, and the server's
   * fifteen-second write throttle makes that overlap free.
   *
   * Starting it cannot make anybody present. By the time `payload` exists the server has
   * already accepted a punch-in, and every beat the service sends is judged by the same chain
   * as a beat from this component.
   *
   * The cleanup deliberately mirrors the web: leaving this screen stops the service, exactly
   * as unmounting stops the interval. Locking the phone does NOT unmount, which is precisely
   * the case being solved for.
   */
  const sessionIsLive = Boolean(payload) && !payload?.is_final;

  useEffect(() => {
    if (lecture.attendance_source === "NETWORK") return;
    if (!sessionIsLive) return;

    void startNativeHeartbeat(lecture.id);
    return () => {
      void stopNativeHeartbeat();
    };
  }, [sessionIsLive, lecture.id, lecture.attendance_source]);

  /* ---- Join and leave ---------------------------------------------------- */

  async function punch(action: "punch-in" | "punch-out") {
    setBusy(true);
    setError(null);

    try {
      const response = await fetch(`/api/attendance/${action}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lecture_id: lecture.id }),
      });
      const body = (await response.json()) as AttendancePayload & {
        message?: string;
        reason?: string;
      };

      if (!response.ok) {
        // A 409 still carries the authoritative payload — show it rather than nothing.
        // This runs FIRST because apply() clears the previous refusal; setting the new one
        // before it would hand the reason straight back again.
        if (body.attendance_session_id) apply(body);

        setError(body.message ?? "That did not work. Try again.");
        // Which check refused, so the screen can offer the camera rather than a dead end.
        setBlocked(
          body.reason
            ? { reason: body.reason, occasion: action === "punch-in" ? "PUNCH_IN" : "PUNCH_OUT" }
            : null,
        );
        if (body.verification) setVerification(body.verification);
        return;
      }
      apply(body);
    } catch {
      setError("Could not reach the server. Your earned time is safe.");
    } finally {
      setBusy(false);
    }
  }

  /* ---- The face check ---------------------------------------------------- */

  /**
   * Send the frames, then let the thing that was refused try again.
   *
   * The browser posts pixels and gets back "OK" or a reason. It never sends a score, a
   * match boolean, or a liveness verdict — /api/face/check runs the provider server-side
   * and writes a row, and the chain later asks only whether that row exists. There is no
   * field in this request that could make a check pass.
   */
  async function runFaceCheck(occasion: FaceOccasion, frames: CapturedFrames) {
    setFaceBusy(true);
    setFaceError(null);

    try {
      const response = await fetch("/api/face/check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lecture_id: lecture.id, occasion, images: frames.images }),
      });
      const body = (await response.json()) as { status?: string; message?: string };

      if (body.status !== "OK") {
        // A busy provider is NOT a failed face. The route already separates them; passing
        // its message straight through is what keeps sixty students at 10:00 from being
        // told they are impostors because we are waiting our turn in a queue.
        setFaceError(body.message ?? "That check did not work. Try again.");
        return;
      }

      // The check is recorded. Retry whatever the chain refused.
      if (lecture.attendance_source === "NETWORK") {
        setVerification((current) => current.map((result) => result.method === "FACE" ? { method: "FACE", status: "PASS" } : result));
        await refreshNetworkStatus();
      } else if (occasion === "PUNCH_IN") {
        await punch("punch-in");
      } else if (occasion === "PUNCH_OUT") {
        await punch("punch-out");
      } else {
        await beat();
      }
    } catch {
      setFaceError("Could not reach the server. Try again.");
    } finally {
      setFaceBusy(false);
    }
  }

  /* ---- Not joined yet ---------------------------------------------------- */

  if (!payload) {
    const faceResult = verification.find((result) => result.method === "FACE");
    if (lecture.attendance_source === "NETWORK") {
      return (
        <div className="flex flex-col gap-lg">
          <LectureHeader lecture={lecture} />
          <Card>
            <CardBody className="flex flex-col gap-md">
              <p className="text-body-md text-on-surface">Waiting for verified campus network presence</p>
              <p className="text-body-md text-on-surface-variant">
                Attendance starts after the approved access points detect your verified network identity in this zone. Keep the app signed in. You do not need to tap Join.
              </p>
              {lecture.require_face_verification && faceResult?.reason === CAMERA_CLEARS && (
                <FaceGate reason={CAMERA_CLEARS} busy={faceBusy} error={faceError} actionLabel="Verify identity" onCapture={(frames) => runFaceCheck("PUNCH_IN", frames)} onRetry={() => void refreshNetworkStatus()} />
              )}
              {lecture.require_face_verification && faceResult && faceResult.reason !== CAMERA_CLEARS && faceResult.status === "FAIL" && (
                <p className="text-body-md text-error">{describePause(faceResult.reason ?? "FACE_CHECK_REQUIRED").what} {describePause(faceResult.reason ?? "FACE_CHECK_REQUIRED").whatToDo}</p>
              )}
              {offline && <p className="text-body-md text-status-paused">Reconnecting to the attendance server…</p>}
            </CardBody>
          </Card>
          <KeepScreenOpenNotice />
        </div>
      );
    }
    return (
      <div className="flex flex-col gap-lg">
        <LectureHeader lecture={lecture} />
        <Card>
          <CardBody className="flex flex-col gap-md">
            <p className="text-body-md text-on-surface-variant">
              You need <Data className="text-on-surface">{formatDuration(lecture.required_seconds)}</Data> of
              verified presence out of{" "}
              <Data className="text-on-surface">{formatDuration(lecture.countable_total_seconds)}</Data> to be
              marked present — that is {lecture.attendance_threshold}%.
            </p>
            <p className="text-body-md text-on-surface-variant">
              The requirement is measured against the whole lecture, so joining now costs you
              the time already gone. Joining does not make you present; staying does.
            </p>
            {error && !blocked && <p className="text-body-md text-error">{error}</p>}

            {blocked ? (
              <FaceGate
                reason={blocked.reason}
                busy={faceBusy}
                error={faceError}
                actionLabel="Verify and join"
                onCapture={(frames) => runFaceCheck(blocked.occasion, frames)}
                onRetry={() => void punch("punch-in")}
              />
            ) : (
              <Button onClick={() => void punch("punch-in")} disabled={busy}>
                {busy ? "Joining…" : "Join this lecture"}
              </Button>
            )}
          </CardBody>
        </Card>
        <KeepScreenOpenNotice />
      </div>
    );
  }

  /* ---- Live -------------------------------------------------------------- */

  const presentation = STATUS_PRESENTATION[payload.status];
  const tone = presentation.tone;
  const pause = describePause(payload.pause_reason);

  return (
    <div className="flex flex-col gap-xl">
      <LectureHeader lecture={lecture} />

      {/* The instrument */}
      {/* Same rule as the sign-in shell: a decorative glow must never be able to widen the
          page on a narrow phone, so it is clamped to the viewport and clipped. */}
      <section className="relative flex flex-col items-center justify-center overflow-hidden py-sm">
        <div className="radial-glow pointer-events-none absolute left-1/2 top-1/2 h-[min(320px,88vw)] w-[min(320px,88vw)] -translate-x-1/2 -translate-y-1/2 rounded-full" />

        <StatusPill status={payload.status} className="relative mb-md" />

        <ProgressRing
          percentage={payload.percentage}
          requiredPercentage={lecture.attendance_threshold}
          tone={tone}
        >
          <Data className={cx("text-headline-lg", TONE_CLASSES[tone].text)}>{payload.percentage}%</Data>
          <span className="text-body-md text-on-surface-variant">
            of {lecture.attendance_threshold}% required
          </span>
        </ProgressRing>

        {/* max-w-sm here was max-width: 8px — see the note in EmptyState. This is the line
            that tells a student WHY counting stopped, so collapsing it to one character per
            line made the most important sentence on the screen unreadable. */}
        <p className="relative mt-md max-w-[46ch] text-center text-body-md text-on-surface-variant">
          {payload.status === "PAUSED" ? `${pause.what} ${pause.whatToDo}` : presentation.headline}
        </p>
      </section>

      {/* The camera, only when a camera is what is actually being asked for. */}
      {(blocked || payload.pause_reason === CAMERA_CLEARS) && !payload.is_final && (
        <Card>
          <CardBody>
            <FaceGate
              // A refusal we were handed beats one inferred from the paused state: it names
              // the action the student actually tried.
              reason={blocked?.reason ?? payload.pause_reason ?? CAMERA_CLEARS}
              busy={faceBusy}
              error={faceError}
              actionLabel={blocked?.occasion === "PUNCH_OUT" ? "Verify and leave" : "Verify"}
              onCapture={(frames) => runFaceCheck(blocked?.occasion ?? "RESUME", frames)}
              onRetry={() => void (lecture.attendance_source === "NETWORK" ? refreshNetworkStatus() : beat())}
            />
          </CardBody>
        </Card>
      )}

      {/* Verified / required / remaining */}
      <section className="grid grid-cols-3 border-y border-hairline py-md">
        <Stat label="Verified" value={formatDuration(payload.verified_seconds)} bordered />
        <Stat label="Required" value={formatDuration(payload.required_seconds)} bordered />
        <Stat
          label="Remaining"
          value={payload.remaining_seconds === 0 ? "Met" : formatDuration(payload.remaining_seconds)}
          highlight={payload.remaining_seconds === 0}
        />
      </section>

      {/* The verification chain, described honestly */}
      <Card>
        <CardHeader>
          <span className="text-body-md text-on-surface">Verification</span>
          {offline && (
            <span className="flex items-center gap-xs text-body-md text-status-paused">
              <Icon name="cloud_off" size={16} />
              Reconnecting
            </span>
          )}
        </CardHeader>
        <CardBody className="p-0">
          {verification.map((result) => (
            <VerificationRow
              key={result.method}
              label={METHOD_PRESENTATION[result.method].label}
              status={result.status}
              detail={
                result.status === "NOT_ENABLED"
                  ? notEnabledExplanation(result.method)
                  : METHOD_PRESENTATION[result.method].establishes
              }
            />
          ))}
        </CardBody>
      </Card>

      <Timeline lecture={lecture} payload={payload} />

      {/* Actions */}
      <section className="flex flex-col gap-md border-t border-hairline pt-md">
        {error && <p className="text-body-md text-error">{error}</p>}
        <KeepScreenOpenNotice />
        {!payload.is_final && lecture.attendance_source !== "NETWORK" && (
          <Button variant="ghost" onClick={() => void punch("punch-out")} disabled={busy}>
            {busy ? "Ending…" : "End session"}
          </Button>
        )}
      </section>
    </div>
  );
}

/* ---------------------------------------------------------------------------
   Pieces
   --------------------------------------------------------------------------- */

/**
 * What to show when the chain refused.
 *
 * THE BRANCH THAT MATTERS: only FACE_CHECK_REQUIRED opens a camera. A student whose face is
 * not registered, or who has not consented, cannot fix that by photographing themselves
 * again — they need the profile screen, and offering a Verify button would have them try
 * repeatedly against a check that cannot pass. Everything else falls through to the plain
 * words PAUSE_REASONS already holds.
 */
function FaceGate({
  reason,
  busy,
  error,
  actionLabel,
  onCapture,
  onRetry,
}: {
  reason: string;
  busy: boolean;
  error: string | null;
  actionLabel: string;
  onCapture: (frames: CapturedFrames) => void | Promise<void>;
  onRetry: () => void;
}) {
  const described = describePause(reason);

  if (reason === CAMERA_CLEARS) {
    return (
      <div className="flex flex-col gap-md">
        <p className="flex items-start gap-sm text-body-md text-on-surface">
          <Icon name="photo_camera" size={18} className="mt-0.5 shrink-0 text-status-paused" />
          <span>
            {described.what} {described.whatToDo}
          </span>
        </p>

        {error && (
          <p role="alert" className="flex items-start gap-sm text-body-md text-error">
            <Icon name="error" size={16} className="mt-0.5 shrink-0" />
            {error}
          </p>
        )}

        <CameraCapture
          actionLabel={actionLabel}
          busy={busy}
          onCapture={onCapture}
          helpText="Two photos, about a second and a half apart. Look at the camera, then turn your head a little — that small movement is what tells a real person from a photograph held up to the lens."
        />
      </div>
    );
  }

  if (PROFILE_FIXES.has(reason)) {
    return (
      <div className="flex flex-col gap-md">
        <p className="flex items-start gap-sm text-body-md text-on-surface">
          <Icon name="badge" size={18} className="mt-0.5 shrink-0 text-status-paused" />
          <span>
            {described.what} {described.whatToDo}
          </span>
        </p>
        <Link href="/student/profile" className="w-fit">
          <Button variant="ghost">
            <Icon name="arrow_forward" size={16} />
            Go to your profile
          </Button>
        </Link>
      </div>
    );
  }

  // Everything else: say what it is, and let them try again. Network problems clear
  // themselves; a misconfiguration is ours to fix and the copy says so.
  return (
    <div className="flex flex-col gap-md">
      <p className="flex items-start gap-sm text-body-md text-on-surface">
        <Icon name="info" size={18} className="mt-0.5 shrink-0 text-status-paused" />
        <span>
          {described.what} {described.whatToDo}
        </span>
      </p>
      <Button variant="ghost" onClick={onRetry} disabled={busy}>
        Try again
      </Button>
    </div>
  );
}

function LectureHeader({ lecture }: { lecture: SessionLecture }) {
  return (
    <header className="flex flex-col gap-xs">
      <h1 className="text-headline-sm font-geist text-on-surface">{lecture.title}</h1>
      <p className="text-body-md text-on-surface-variant">
        {lecture.faculty_name ? `${lecture.faculty_name} · ` : ""}
        {formatTimeRange(lecture.start_at, lecture.end_at)}
        {lecture.lunch_start_at && lecture.lunch_end_at
          ? ` · lunch ${formatTime(lecture.lunch_start_at)}–${formatTime(lecture.lunch_end_at)}`
          : ""}
      </p>
    </header>
  );
}

function Stat({
  label,
  value,
  bordered = false,
  highlight = false,
}: {
  label: string;
  value: string;
  bordered?: boolean;
  highlight?: boolean;
}) {
  return (
    <div className={cx("flex flex-col items-center px-xs", bordered && "border-r border-hairline")}>
      <StatLabel>{label}</StatLabel>
      <Data className={cx("mt-xs", highlight ? "text-status-counting" : "text-on-surface")}>{value}</Data>
    </div>
  );
}

function Timeline({ lecture, payload }: { lecture: SessionLecture; payload: AttendancePayload }) {
  const { start_at: start, effective_end: end } = lecture;

  const segments: TimelineSegment[] = payload.intervals.map((interval) => ({
    start: fractionOfWindow(interval.start_time, start, end),
    end: fractionOfWindow(interval.effective_end, start, end),
    kind: "verified" as const,
  }));

  if (lecture.lunch_start_at && lecture.lunch_end_at) {
    segments.push({
      start: fractionOfWindow(lecture.lunch_start_at, start, end),
      end: fractionOfWindow(lecture.lunch_end_at, start, end),
      kind: "lunch",
    });
  }

  const now = payload.server_time;
  const inWindow = now >= start && now <= end;

  const labels = [formatTime(start)];
  if (lecture.lunch_start_at) labels.push(formatTime(lecture.lunch_start_at));
  labels.push(formatTime(end));

  return (
    <LectureTimeline
      segments={segments}
      nowFraction={inWindow ? fractionOfWindow(now, start, end) : null}
      labels={labels}
    />
  );
}

/**
 * Why a check reads "Not enabled".
 *
 * This copy is deliberate. It is the difference between a student believing the college
 * can see which Wi-Fi they are on and a student knowing it cannot.
 */
function notEnabledExplanation(method: VerificationMethod): string {
  switch (method) {
    case "NETWORK":
      return "Not switched on for this lecture. When it is, it checks that your request reached us from a college network — a browser cannot read which Wi-Fi you are joined to, and a shared campus address cannot tell one student from another.";
    case "FACE":
      return "Not built yet. It is the only check that could confirm the person here is you.";
    default:
      return "Not switched on for this lecture.";
  }
}
