/**
 * The attendance state machine, and the words the product uses for each state.
 *
 * The copy lives here rather than in a screen because tone is a requirement, not a
 * decoration: a student who is below threshold must be told plainly what the gap is
 * without being scolded, and a student on a lunch break must be told, unambiguously, that
 * the hour costs them nothing.
 *
 * Client-safe. Nothing here computes attendance — it only labels what the server sent.
 */

export const ATTENDANCE_STATUSES = [
  "NOT_STARTED",
  "COUNTING",
  "PAUSED",
  "LUNCH_BREAK",
  "THRESHOLD_REACHED",
  "COMPLETED_PRESENT",
  "COMPLETED_ABSENT",
] as const;

export type AttendanceStatus = (typeof ATTENDANCE_STATUSES)[number];

export const LECTURE_STATUSES = [
  "SCHEDULED",
  "ACTIVE",
  "LUNCH_BREAK",
  "COMPLETED",
  "CANCELLED",
] as const;

export type LectureStatus = (typeof LECTURE_STATUSES)[number];

export type VerificationMethod = "SESSION" | "NETWORK" | "FACE";
export type VerificationStatus = "PASS" | "FAIL" | "NOT_ENABLED";

/** Semantic colour roles. These map onto the design system's status hexes. */
export type StatusTone = "counting" | "paused" | "break" | "absent" | "idle";

export interface StatusPresentation {
  /** Short label for a pill. */
  label: string;
  /** One honest sentence for the live view. */
  headline: string;
  tone: StatusTone;
  icon: string;
  /** Is time accruing right now? Drives the pulsing dot, and nothing else. */
  live: boolean;
}

export const STATUS_PRESENTATION: Record<AttendanceStatus, StatusPresentation> = {
  NOT_STARTED: {
    label: "Not started",
    headline: "You have not joined this lecture yet.",
    tone: "idle",
    icon: "radio_button_unchecked",
    live: false,
  },
  COUNTING: {
    label: "Counting",
    headline: "Attendance is being counted.",
    tone: "counting",
    icon: "check_circle",
    live: true,
  },
  PAUSED: {
    // The specific reason is supplied by the server and rendered next to this.
    label: "Paused",
    headline: "Attendance is paused. Time already earned is safe.",
    tone: "paused",
    icon: "pause_circle",
    live: false,
  },
  LUNCH_BREAK: {
    label: "Lunch break",
    headline: "Lunch break — this hour does not count for or against you.",
    tone: "break",
    icon: "lunch_dining",
    live: false,
  },
  THRESHOLD_REACHED: {
    label: "Requirement met",
    headline: "You have met the requirement. Time is still being recorded.",
    tone: "counting",
    icon: "verified",
    live: true,
  },
  COMPLETED_PRESENT: {
    label: "Present",
    headline: "Recorded as present.",
    tone: "counting",
    icon: "task_alt",
    live: false,
  },
  COMPLETED_ABSENT: {
    label: "Absent",
    headline: "Recorded as absent.",
    tone: "absent",
    icon: "cancel",
    live: false,
  },
};

/** Tailwind classes per tone. One place, so a status can never be styled two ways. */
export const TONE_CLASSES: Record<StatusTone, { text: string; bg: string; border: string; dot: string }> = {
  counting: {
    text: "text-status-counting",
    bg: "bg-status-counting/15",
    border: "border-status-counting/30",
    dot: "bg-status-counting",
  },
  paused: {
    text: "text-status-paused",
    bg: "bg-status-paused/15",
    border: "border-status-paused/30",
    dot: "bg-status-paused",
  },
  break: {
    text: "text-status-break",
    bg: "bg-status-break/15",
    border: "border-status-break/30",
    dot: "bg-status-break",
  },
  absent: {
    text: "text-status-absent",
    bg: "bg-status-absent/15",
    border: "border-status-absent/30",
    dot: "bg-status-absent",
  },
  idle: {
    text: "text-status-idle",
    bg: "bg-status-idle/15",
    border: "border-status-idle/30",
    dot: "bg-status-idle",
  },
};

export function resultTone(result: "PRESENT" | "ABSENT" | null): StatusTone {
  if (result === "PRESENT") return "counting";
  if (result === "ABSENT") return "absent";
  return "idle";
}

/**
 * Plain-language reasons for a paused session.
 *
 * "You are off the college network" tells a student what to do. "VERIFICATION_LOST" does
 * not. The server sends the code; this turns it into a sentence and an instruction.
 */
export const PAUSE_REASONS: Record<string, { what: string; whatToDo: string }> = {
  LECTURE_NOT_ACTIVE: {
    what: "This lecture is not running right now.",
    whatToDo: "Attendance resumes when the faculty starts the session.",
  },
  OUTSIDE_WINDOW: {
    what: "The lecture window has closed.",
    whatToDo: "Nothing more can be earned for this lecture.",
  },
  SESSION_EXPIRED: {
    what: "Your sign-in has expired.",
    whatToDo: "Sign in again to resume counting. Time already earned is safe.",
  },
  STUDENT_INACTIVE: {
    what: "Your student record is not active.",
    whatToDo: "Speak to the office — attendance cannot be counted until it is reactivated.",
  },
  NETWORK_NOT_CAMPUS: {
    what: "You are not on the college network.",
    whatToDo: "Reconnect to campus Wi-Fi. Counting resumes within about a minute.",
  },
  NETWORK_NO_ADDRESS: {
    what: "We could not tell which network this request came from.",
    whatToDo: "Reconnect to campus Wi-Fi. If it keeps happening, tell the faculty — this one is on us, not you.",
  },
  NETWORK_NOT_CONFIGURED: {
    // This is a misconfiguration, not the student's doing. Say so, so nobody spends an
    // afternoon rejoining Wi-Fi that was never the problem.
    what: "This lecture requires the college network, but no campus range has been set up.",
    whatToDo: "Tell the faculty — an administrator needs to add the college's network range. Your earned time is safe.",
  },
  HEARTBEAT_TIMEOUT: {
    what: "The server stopped hearing from this screen.",
    whatToDo: "Keep this screen open and unlocked. Counting has already resumed.",
  },
  FACE_CHECK_REQUIRED: {
    // Not an accusation. The student has done nothing wrong; we just need to see them.
    what: "This lecture needs a quick face check.",
    whatToDo: "Tap Verify and look at the camera. It takes a moment and is not repeated while you stay.",
  },
  FACE_NOT_REGISTERED: {
    what: "This lecture uses facial verification, and your face is not registered yet.",
    whatToDo: "Register it under Profile. Nothing is counted until you do.",
  },
  FACE_NO_CONSENT: {
    what: "This lecture uses facial verification, which you have not consented to.",
    whatToDo: "You can give consent under Profile, or speak to the faculty about attending another way.",
  },
  FACE_NOT_CONFIGURED: {
    // A setup problem, not the student's. Say so.
    what: "This lecture requires a face check, but no verification provider is connected.",
    whatToDo: "Tell the faculty — this is a setup problem, not something you can fix. Your earned time is safe.",
  },
};

export function describePause(reason: string | null | undefined): { what: string; whatToDo: string } {
  if (!reason) {
    return {
      what: "Attendance is paused.",
      whatToDo: "Keep this screen open. Counting resumes as soon as verification returns.",
    };
  }
  return (
    PAUSE_REASONS[reason] ?? {
      what: "Attendance is paused.",
      whatToDo: "Keep this screen open. Counting resumes as soon as verification returns.",
    }
  );
}

/** The verification chain, described honestly for the student-facing panel. */
export const METHOD_PRESENTATION: Record<VerificationMethod, { label: string; establishes: string }> = {
  SESSION: {
    label: "Session",
    establishes: "You are signed in and the lecture is running.",
  },
  NETWORK: {
    label: "Campus network",
    // Never oversold. A browser cannot read an SSID, and a campus IP is shared by everyone
    // on it — so this proves where the request came from, not who is holding the phone.
    establishes: "The request reached us from a campus network. It does not prove who is here.",
  },
  FACE: {
    label: "Face check",
    establishes: "The person present is the registered student.",
  },
};
