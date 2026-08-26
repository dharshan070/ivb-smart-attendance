import "server-only";

/**
 * THE FACE PROVIDER SLOT.
 *
 * One adapter satisfies this interface; nothing else in the codebase knows which vendor is
 * in use. The shipped adapter is AWS Rekognition (see ./aws.ts) — swapping it is a change
 * to the switch at the bottom of this file and nothing more.
 *
 * WHAT AN ADAPTER MUST HONOUR
 * ---------------------------
 * 1. The decision happens SERVER-SIDE. An adapter that lets the browser score a match and
 *    post the verdict is not acceptable — that verdict is a client-controlled boolean, and
 *    a client-controlled boolean is exactly what this system refuses to trust.
 * 2. Raw images are never persisted by us. They are compared and discarded.
 * 3. Liveness matters. A still photo of a photo must not pass. An adapter that cannot
 *    assess it must set `supportsLiveness = false` so the limitation is visible rather than
 *    quietly assumed away.
 * 4. Thresholds belong to the ADAPTER. Vendors score on incompatible scales — a distance
 *    where lower is better, a similarity where higher is, 0–1 versus 0–100 — so a shared
 *    constant would be a bug waiting for the next vendor. The adapter returns a `match`
 *    boolean it stands behind, plus the raw score for the audit trail.
 */

export interface FaceImage {
  /** Decoded bytes. Held for the duration of one request and never written down. */
  data: Buffer;
  mimeType: string;
}

/**
 * Where the pixels come from.
 *
 * `liveness_session` is the stronger form and the one the AWS adapter uses: the SERVER
 * created the session, the browser only performed the challenge against it, and the server
 * then fetches both the liveness verdict and the reference frame directly from the vendor.
 * No image transits from the browser to us at all, and the browser never carries a verdict.
 *
 * `images` exists for adapters with no liveness flow, and for local development. It is
 * weaker by construction — the caller is trusting bytes a browser sent.
 */
export type FaceProbe =
  | { kind: "images"; images: FaceImage[] }
  | { kind: "liveness_session"; sessionId: string };

export type FaceFailureReason =
  | "NO_FACE_DETECTED"
  | "MULTIPLE_FACES"
  | "POOR_QUALITY"
  | "LIVENESS_FAILED"
  | "NO_MATCH"
  | "SESSION_EXPIRED"
  /**
   * The provider is rate-limiting us, not rejecting the student.
   *
   * Distinct from PROVIDER_ERROR on purpose. A throttle must NEVER be shown as "your face
   * did not match" — that tells sixty students queueing at 10:00 that they are impostors
   * when the truth is that we are waiting our turn.
   */
  | "PROVIDER_BUSY"
  | "PROVIDER_ERROR"
  | "NOT_CONFIGURED";

export interface FaceEnrolRequest {
  studentId: string;
  source: FaceProbe;
}

export type FaceEnrolResult =
  | { ok: true; template: Buffer; modelVersion: string; quality: number | null }
  | { ok: false; reason: FaceFailureReason; detail?: string };

export interface FaceVerifyRequest {
  studentId: string;
  /** Whatever `enrol` returned, straight back out of face_templates. */
  template: Buffer;
  probe: FaceProbe;
  requireLiveness: boolean;
}

export type FaceVerifyResult =
  | {
      ok: true;
      /** The adapter's own decision, on its own scale. It owns the threshold. */
      match: boolean;
      matchScore: number;
      /** null when the provider cannot assess liveness at all. */
      livenessScore: number | null;
      modelVersion: string;
      /**
       * Whatever the vendor said that is worth keeping — its own recommended thresholds,
       * the threshold we applied, how many retries it took.
       *
       * Stored in face_verification_checks.metadata so a guessed threshold can eventually
       * become a calibrated one. MUST NOT contain an image, or anything from which one
       * could be reconstructed.
       */
      detail?: Record<string, unknown>;
    }
  | { ok: false; reason: FaceFailureReason; detail?: string };

export interface FaceProvider {
  /** Recorded on every check, so a register stays interpretable after a vendor change. */
  readonly name: string;
  readonly modelVersion: string;
  readonly supportsLiveness: boolean;

  /**
   * Start a liveness challenge, server-side, and return the id the browser needs to perform
   * it. Only implemented by adapters whose flow is session-based.
   */
  beginLiveness?(): Promise<{ sessionId: string } | { error: FaceFailureReason; detail?: string }>;

  enrol(request: FaceEnrolRequest): Promise<FaceEnrolResult>;
  verify(request: FaceVerifyRequest): Promise<FaceVerifyResult>;

  /**
   * Remove any copy the provider holds. Called when a student withdraws consent.
   *
   * For an adapter returning a local embedding this is a no-op. For one that stores the
   * biometric on the vendor's side — which the AWS adapter does — this is the ONLY thing
   * that actually honours the withdrawal, which is why it is part of the interface rather
   * than an afterthought.
   */
  deleteTemplate(template: Buffer): Promise<void>;
}

/* ===========================================================================
   Registry
   =========================================================================== */

/** Every adapter this build knows how to construct. Add a name when you add a file. */
const REGISTERED = new Set(["aws-rekognition", "facepp"]);

let cached: FaceProvider | null | undefined;

export function faceProviderName(): string {
  return (process.env.IVB_FACE_PROVIDER ?? "none").trim().toLowerCase() || "none";
}

/**
 * Is a provider configured at all?
 *
 * Synchronous, and deliberately does NOT construct the adapter — pages and guards only need
 * to know whether face verification is available, and constructing an SDK client to answer
 * that would drag the vendor's SDK into every bundle that asks.
 *
 * An unknown name THROWS rather than falling back to "none". Silently degrading would turn
 * a typo in an environment variable into a term where nobody's face is ever checked and
 * nobody notices.
 */
export function isFaceEnabled(): boolean {
  const configured = faceProviderName();
  if (configured === "none") return false;

  if (!REGISTERED.has(configured)) {
    throw new Error(
      `IVB_FACE_PROVIDER is set to "${configured}", but no adapter is registered for it. ` +
        `Register one in src/lib/verification/face/provider.ts, or set it to "none".`,
    );
  }
  return true;
}

/**
 * The configured provider, or null when none is connected.
 *
 * Async so the vendor SDK is imported only by the request paths that actually run a check —
 * a heartbeat should not pay to load a face SDK it will never call.
 *
 * There is deliberately no default and no fallback implementation. A "mock" provider that
 * returned a match would be the single most dangerous file in this repository: every layer
 * above it is built to trust this answer. A test asserts none exists.
 */
export async function faceProvider(): Promise<FaceProvider | null> {
  if (cached !== undefined) return cached;

  if (!isFaceEnabled()) {
    cached = null;
    return cached;
  }

  // Imported lazily so a build using one vendor does not carry the other's SDK.
  if (faceProviderName() === "facepp") {
    const { faceppProvider } = await import("@/lib/verification/face/facepp");
    cached = faceppProvider();
    return cached;
  }

  const { rekognitionProvider } = await import("@/lib/verification/face/aws");
  cached = rekognitionProvider();
  return cached;
}

/** The consent text version a student agreed to. Bump it when the wording changes. */
export const FACE_POLICY_VERSION = "2026-08-face-v1";
