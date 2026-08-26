import "server-only";

import type {
  FaceEnrolRequest,
  FaceEnrolResult,
  FaceFailureReason,
  FaceImage,
  FaceProbe,
  FaceProvider,
  FaceVerifyRequest,
  FaceVerifyResult,
} from "@/lib/verification/face/provider";

/**
 * Face++ (Megvii) adapter.
 *
 * Ported from a working Apps Script prototype, so the awkward parts below are learned
 * rather than guessed.
 *
 * ⚠️ WHERE THE BIOMETRIC LIVES — READ THIS
 * ----------------------------------------
 * Face++ `face_token`s expire after 72 hours unless the face is added to a FaceSet, which
 * stores it on MEGVII'S SERVERS. So `face_templates.embedding` holds a POINTER to a face
 * held by a third party in China — not a self-contained embedding, whatever the column name
 * suggests.
 *
 * For a college holding Indian students' biometrics under the DPDP Act that is a legal
 * question, not a technical one. `deleteTemplate` below removes Megvii's copy, which is what
 * makes consent withdrawal mean anything at all here. Before this touches a real class,
 * someone has to decide whether student faces may leave the country. A self-hosted embedding
 * model would put a real vector in that column and keep everything on campus.
 */

const API_BASE = "https://api-us.faceplusplus.com/facepp/v3";

/** The FaceSet is what stops tokens expiring after 72 hours. One per deployment. */
const DEFAULT_FACESET = "ivb-students";

/**
 * Face++ confidence is 0–100. 80 is a STARTING GUESS, not a calibrated value — Face++
 * suggests 70–80 for ordinary authentication and 80+ for high security.
 *
 * Every comparison stores the vendor's own recommended thresholds in
 * face_verification_checks.metadata. After a few hundred real captures,
 * `select * from ivb_face_calibration` tells you where this should actually sit. Until
 * then it is a guess, and should be described as one.
 */
const DEFAULT_MATCH_THRESHOLD = 80;

/**
 * How different two challenge frames must be before we believe a person moved.
 *
 * Crude on purpose — see supportsLiveness below.
 */
const DEFAULT_LIVENESS_DIFFERENCE = 0.012;

function config() {
  return {
    apiKey: process.env.IVB_FACEPP_API_KEY?.trim() ?? "",
    apiSecret: process.env.IVB_FACEPP_API_SECRET?.trim() ?? "",
    faceSet: process.env.IVB_FACEPP_FACESET?.trim() || DEFAULT_FACESET,
    matchThreshold: numberFromEnv("IVB_FACE_MATCH_THRESHOLD", DEFAULT_MATCH_THRESHOLD),
    livenessDifference: numberFromEnv("IVB_FACEPP_LIVENESS_DIFF", DEFAULT_LIVENESS_DIFFERENCE, 1),
  };
}

function numberFromEnv(name: string, fallback: number, max = 100): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 && value <= max ? value : fallback;
}

/* ---------------------------------------------------------------------------
   Talking to Face++
   --------------------------------------------------------------------------- */

interface FaceppResponse {
  error_message?: string;
  faces?: Array<{ face_token: string; face_rectangle?: unknown }>;
  confidence?: number;
  thresholds?: Record<string, number>;
  faceset_token?: string;
  face_added?: number;
  [key: string]: unknown;
}

/**
 * One Face++ call, with the retry the free tier makes mandatory.
 *
 * The free key shares a 3 QPS pool with EVERY OTHER FREE FACE++ USER, so
 * CONCURRENCY_LIMIT_EXCEEDED is routine rather than exceptional. A sixty-student lecture
 * all punching in at 10:00 will hit it hard. Retrying with backoff is the difference
 * between "please wait" and a hall full of students being told their face did not match.
 */
async function call(
  endpoint: string,
  params: Record<string, string>,
): Promise<{ ok: true; body: FaceppResponse; attempts: number } | { ok: false; reason: FaceFailureReason; detail: string; attempts: number }> {
  const { apiKey, apiSecret } = config();

  if (!apiKey || !apiSecret) {
    return { ok: false, reason: "NOT_CONFIGURED", detail: "Face++ credentials are not set.", attempts: 0 };
  }

  const maxAttempts = 4;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    let body: FaceppResponse;
    let status: number;

    try {
      const response = await fetch(`${API_BASE}/${endpoint}`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ api_key: apiKey, api_secret: apiSecret, ...params }),
      });
      status = response.status;
      body = (await response.json()) as FaceppResponse;
    } catch (error) {
      if (attempt === maxAttempts) {
        return {
          ok: false,
          reason: "PROVIDER_ERROR",
          detail: error instanceof Error ? error.message : "network error",
          attempts: attempt,
        };
      }
      await sleep(800 * attempt);
      continue;
    }

    const message = body.error_message ?? "";

    // The one error worth waiting out rather than reporting.
    if (message.includes("CONCURRENCY_LIMIT_EXCEEDED")) {
      if (attempt === maxAttempts) {
        return { ok: false, reason: "PROVIDER_BUSY", detail: message, attempts: attempt };
      }
      await sleep(800 * attempt);
      continue;
    }

    if (status === 200 && !message) {
      return { ok: true, body, attempts: attempt };
    }

    return { ok: false, reason: mapError(message), detail: message, attempts: attempt };
  }

  return { ok: false, reason: "PROVIDER_ERROR", detail: "exhausted retries", attempts: maxAttempts };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function mapError(message: string): FaceFailureReason {
  if (message.includes("AUTHENTICATION_ERROR")) return "NOT_CONFIGURED";
  if (message.includes("INVALID_IMAGE_SIZE")) return "POOR_QUALITY";
  if (message.includes("IMAGE_FILE_TOO_LARGE")) return "POOR_QUALITY";
  if (message.includes("IMAGE_ERROR_UNSUPPORTED_FORMAT")) return "POOR_QUALITY";
  if (message.includes("INVALID_IMAGE_URL")) return "POOR_QUALITY";
  return "PROVIDER_ERROR";
}

/** Face++ wants raw base64 — the `data:image/jpeg;base64,` prefix makes it reject the image. */
function toBase64(image: FaceImage): string {
  return image.data.toString("base64");
}

function imagesFrom(probe: FaceProbe): FaceImage[] | null {
  // Face++ has no server-created liveness session, so a session id means nothing here.
  return probe.kind === "images" ? probe.images : null;
}

/* ---------------------------------------------------------------------------
   Liveness — a challenge, not a certification
   --------------------------------------------------------------------------- */

/**
 * How different are two frames?
 *
 * A very crude mean-absolute-difference over the raw encoded bytes. It is NOT image
 * analysis: it cannot tell a blink from a change in lighting, and it does not know where
 * the face is.
 *
 * ⚠️ THIS IS NOT CERTIFIED ANTI-SPOOFING. It defeats a held-up printed photograph, because
 * a rigid sheet of paper produces near-identical frames. It does NOT defeat a video replay,
 * a second phone held to the camera, or anyone who simply wobbles the photo. Face++ silent
 * liveness is a paid SDK product; this is the honest stand-in, and it must never be
 * described as more.
 */
function frameDifference(a: FaceImage, b: FaceImage): number {
  const length = Math.min(a.data.length, b.data.length);
  if (length === 0) return 0;

  const step = Math.max(1, Math.floor(length / 4096));
  let total = 0;
  let samples = 0;

  for (let i = 0; i < length; i += step) {
    total += Math.abs(a.data[i]! - b.data[i]!);
    samples += 1;
  }

  // 0..1, where 0 is "identical bytes".
  return samples === 0 ? 0 : total / samples / 255;
}

/* ---------------------------------------------------------------------------
   The adapter
   --------------------------------------------------------------------------- */

let faceSetReady = false;

async function ensureFaceSet(): Promise<void> {
  if (faceSetReady) return;

  const result = await call("faceset/create", {
    outer_id: config().faceSet,
    display_name: "IVB students",
  });

  // Already existing is the expected steady state, not a problem.
  if (!result.ok && !result.detail.includes("FACESET_EXIST")) {
    throw new Error(`Could not create the Face++ FaceSet: ${result.detail}`);
  }
  faceSetReady = true;
}

export function faceppProvider(): FaceProvider {
  return {
    name: "facepp",
    modelVersion: "facepp-v3",

    // True, but read frameDifference() before trusting it. It is a challenge, not a
    // certified anti-spoofing check, and the code says so where it is implemented.
    supportsLiveness: true,

    async enrol(request: FaceEnrolRequest): Promise<FaceEnrolResult> {
      const images = imagesFrom(request.source);
      if (!images || images.length === 0) {
        return { ok: false, reason: "NO_FACE_DETECTED", detail: "No image supplied." };
      }

      const detected = await call("detect", { image_base64: toBase64(images[0]!) });
      if (!detected.ok) {
        return { ok: false, reason: detected.reason, detail: detected.detail };
      }

      const faces = detected.body.faces ?? [];

      // Exactly one. Zero means we have nothing to register; more than one means we would
      // be guessing which person is the student, and guessing here binds the wrong face to
      // an account for the rest of term.
      if (faces.length === 0) return { ok: false, reason: "NO_FACE_DETECTED" };
      if (faces.length > 1) return { ok: false, reason: "MULTIPLE_FACES" };

      const token = faces[0]!.face_token;

      // Without this the token silently stops working after 72 hours, and every check the
      // following week fails for reasons nobody can see.
      await ensureFaceSet();
      const added = await call("faceset/addface", {
        outer_id: config().faceSet,
        face_tokens: token,
      });
      if (!added.ok) {
        return { ok: false, reason: added.reason, detail: added.detail };
      }

      return {
        ok: true,
        template: Buffer.from(token, "utf8"),
        modelVersion: "facepp-v3",
        quality: null,
      };
    },

    async verify(request: FaceVerifyRequest): Promise<FaceVerifyResult> {
      const images = imagesFrom(request.probe);
      if (!images || images.length === 0) {
        return { ok: false, reason: "NO_FACE_DETECTED", detail: "No image supplied." };
      }

      const { matchThreshold, livenessDifference } = config();
      let livenessScore: number | null = null;

      if (request.requireLiveness) {
        // A single frame cannot evidence anything about liveness. Refusing is the honest
        // answer; scoring it anyway would be inventing a number.
        if (images.length < 2) {
          return {
            ok: false,
            reason: "LIVENESS_FAILED",
            detail: "The liveness challenge needs two frames and only one arrived.",
          };
        }

        const difference = frameDifference(images[0]!, images[1]!);
        livenessScore = Math.round(Math.min(1, difference / livenessDifference) * 100);

        if (difference < livenessDifference) {
          return { ok: false, reason: "LIVENESS_FAILED" };
        }
      }

      const compared = await call("compare", {
        face_token1: request.template.toString("utf8"),
        image_base64_2: toBase64(images[0]!),
      });

      if (!compared.ok) {
        return { ok: false, reason: compared.reason, detail: compared.detail };
      }

      // No face in the probe returns HTTP 200 with no confidence at all. That is a failed
      // match, not a crash and not an error.
      const confidence = compared.body.confidence;
      if (typeof confidence !== "number") {
        return { ok: false, reason: "NO_FACE_DETECTED" };
      }

      return {
        ok: true,
        match: confidence >= matchThreshold,
        matchScore: confidence,
        livenessScore,
        modelVersion: "facepp-v3",
        // Face++'s own recommended thresholds, kept so the guess above can eventually
        // become a calibrated number. See the ivb_face_calibration view.
        detail: {
          thresholds: compared.body.thresholds ?? null,
          applied_threshold: matchThreshold,
          attempts: compared.attempts,
        },
      };
    },

    async deleteTemplate(template: Buffer): Promise<void> {
      // This is what makes "withdraw consent" mean something. Without it, Megvii keeps the
      // face after the student has said no.
      const result = await call("faceset/removeface", {
        outer_id: config().faceSet,
        face_tokens: template.toString("utf8"),
      });

      if (!result.ok && !result.detail.includes("INVALID_FACE_TOKENS_SIZE")) {
        throw new Error(`Could not remove the face from Face++: ${result.detail}`);
      }
    },
  };
}
