import "server-only";

/**
 * THE PRESENCE SOURCE SLOT.
 *
 * Attendance that survives a locked phone cannot be driven by the phone. It has to come from
 * the network, which already knows continuously which devices are associated with which
 * access point. This file is the contract every Wi-Fi controller adapter satisfies, so the
 * rest of the system never learns which vendor the college actually runs.
 *
 * NOTHING IS REGISTERED HERE YET, deliberately. Which adapter gets written depends on answers
 * only the college IT team has — see IT-REQUIREMENTS.md. Writing a Meraki adapter before
 * knowing they run Aruba would be guessing dressed up as progress.
 *
 * WHAT AN ADAPTER MUST HONOUR
 * ---------------------------
 * 1. It reports what the controller SAW, never what it assumes. If the controller went quiet,
 *    the honest report is "no observation", not "probably still there". An outage must never
 *    manufacture attendance.
 * 2. Timestamps are the SERVER's, not the controller's. Controller clocks drift, and a drifted
 *    clock would place intervals at the wrong instants. The adapter records when the
 *    observation was *taken*, and `ivb_heartbeat` still stamps against Postgres.
 * 3. Credentials never appear in code, in a NEXT_PUBLIC_ variable, or in an observation. They
 *    live with the on-campus agent that holds them.
 * 4. An adapter that cannot distinguish one student from another must say so via
 *    `identityKind`, rather than inventing an identity.
 */

/* ===========================================================================
   What an observation is
   =========================================================================== */

/**
 * Who the controller saw.
 *
 * These are NOT interchangeable, and the difference decides how trustworthy the whole feature
 * is:
 *
 *   network_username — the college Wi-Fi uses per-student logins (WPA2/WPA3-Enterprise,
 *   802.1X). The controller knows the student BY NAME because they authenticated. No device
 *   registration, nothing to spoof, nothing broken by MAC randomisation. Strongly preferred.
 *
 *   device_mac — the Wi-Fi is a shared password, so the controller only knows a hardware
 *   address. iOS 14+ and Android 10+ randomise that address per network. It is stable for a
 *   given SSID, so one-time registration works — but a student can regenerate it, and the
 *   "Private Address" toggle silently breaks the mapping. Workable, weaker, and needs a
 *   "your device is no longer being seen" warning on the student's screen.
 */
export type PresenceIdentity =
  | { kind: "network_username"; username: string }
  | { kind: "device_mac"; mac: string };

export type PresenceEvent =
  /** The device has just joined. */
  | "ASSOCIATED"
  /** The device was still there when we looked. The ordinary case. */
  | "STILL_ASSOCIATED"
  /**
   * The device has left, and the controller told us WHEN.
   * Only sources with `reportsDisconnects` can ever emit this.
   */
  | "DISASSOCIATED";

export interface PresenceObservation {
  identity: PresenceIdentity;
  event: PresenceEvent;

  /** Access point name or BSSID. Meaningless on its own — see the AP-to-room mapping. */
  accessPoint: string;
  ssid: string;

  /**
   * When this was true, as an absolute instant.
   *
   * For a poll, this is when the poll ran. For a disconnect event, it is the controller's
   * stop time. Either way the engine credits only up to it — the same rule that already
   * governs `last_heartbeat_at`.
   */
  observedAt: string;

  /** Optional, for diagnosing edge-of-room flapping. Never affects attendance. */
  signalDbm?: number | null;
}

/* ===========================================================================
   The adapter contract
   =========================================================================== */

export interface PresenceSource {
  /** Recorded on every observation, so a register stays readable after a vendor change. */
  readonly vendor: string;

  /**
   * How presence arrives.
   *
   *   poll — the agent asks "who is connected right now?" on a timer. Simple, universal, and
   *   the disconnect time is only known to within one interval.
   *
   *   push — the controller or RADIUS server sends session records as they happen. Gives
   *   exact start and stop instants, and less load.
   */
  readonly mode: "poll" | "push";

  readonly identityKind: PresenceIdentity["kind"];

  /**
   * Can this source tell us the exact moment a device left?
   *
   * When false, a departure is only ever inferred from absence, and attendance must close at
   * the LAST CONFIRMED OBSERVATION — never at the moment we noticed. That is the same
   * discipline as `effective_interval_end = COALESCE(end_time, last_heartbeat_at)`, and it is
   * why a polling source is safe despite being coarse: it under-credits rather than over-credits.
   */
  readonly reportsDisconnects: boolean;

  /** Poll sources only. Returns every device currently associated with the watched SSIDs. */
  poll?(): Promise<PresenceObservation[]>;

  /** Push sources only. Normalises one vendor payload into observations. */
  parse?(payload: unknown): PresenceObservation[];

  /**
   * Is the controller reachable and are the credentials good?
   *
   * Called on a schedule, and surfaced on the faculty live register. A presence source that
   * has silently stopped working must be VISIBLE — otherwise a hall full of students quietly
   * stops accruing time and nobody finds out until the register is wrong.
   */
  healthCheck(): Promise<{ ok: boolean; detail?: string }>;
}

/* ===========================================================================
   Configuration
   =========================================================================== */

export interface PresenceSourceConfig {
  /** Matches a registered adapter name. Unknown values must THROW, never default. */
  vendor: string;

  /** Controller base URL. LAN-only in practice; the agent holds it, not this application. */
  controllerUrl?: string;

  /**
   * Which SSIDs count as "college Wi-Fi".
   *
   * Required, and deliberately not optional-with-a-default: a source that counted every SSID
   * would credit a student sitting on a guest network or a personal hotspot named anything.
   */
  ssids: string[];

  /** Poll sources only. 30–60s is the useful range; below that is load without accuracy. */
  pollIntervalSeconds?: number;

  /**
   * How long a device may go unseen before its interval is closed.
   *
   * Distinct from the engine's 90-second heartbeat grace: Wi-Fi association legitimately
   * flaps at the edge of a room, and a device roaming between two APs in the same hall can
   * miss a poll. Closing on the first missed poll would shred a student's afternoon into
   * fragments. The engine still credits only to the last confirmed sighting either way.
   */
  missedObservationGraceSeconds?: number;
}

/* ===========================================================================
   Registry
   =========================================================================== */

/** Every adapter this build knows how to construct. Empty until IT answers. */
const REGISTERED = new Set<string>([]);

export function presenceVendorName(): string {
  return (process.env.IVB_PRESENCE_VENDOR ?? "none").trim().toLowerCase() || "none";
}

/**
 * Is a network presence source configured?
 *
 * Synchronous and deliberately does not construct the adapter — pages and guards only need to
 * know whether the feature exists.
 *
 * An unknown vendor name THROWS rather than falling back to "none". Silently degrading would
 * turn a typo in an environment variable into a term where a hall of students accrues nothing
 * and nobody notices until the register is wrong.
 */
export function isNetworkPresenceEnabled(): boolean {
  const configured = presenceVendorName();
  if (configured === "none") return false;

  if (!REGISTERED.has(configured)) {
    throw new Error(
      `IVB_PRESENCE_VENDOR is set to "${configured}", but no adapter is registered for it. ` +
        `Write one against PresenceSource in src/lib/presence/source.ts, add its name to ` +
        `REGISTERED, or set the variable to "none".`,
    );
  }
  return true;
}

/**
 * The configured source, or null when none is connected.
 *
 * There is no default adapter and there is no mock. A presence source that reported students
 * as present without asking a controller would be the most dangerous file in this repository:
 * everything above it is built to trust its answer, and it would hand out attendance to an
 * empty room.
 */
export async function presenceSource(): Promise<PresenceSource | null> {
  if (!isNetworkPresenceEnabled()) return null;

  // ---- Register adapters here, once the college's controller is known -----
  //
  //   const { merakiSource } = await import("@/lib/presence/meraki");
  //   if (vendor === "meraki") return merakiSource();
  //
  // Keep the switch exhaustive and let anything unrecognised throw.
  throw new Error(
    `No presence adapter is implemented yet for "${presenceVendorName()}". See ` +
      `ARCHITECTURE-network-presence.md and IT-REQUIREMENTS.md.`,
  );
}
