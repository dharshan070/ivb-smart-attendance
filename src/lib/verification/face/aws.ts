import "server-only";

import {
  CreateCollectionCommand,
  CreateFaceLivenessSessionCommand,
  DeleteFacesCommand,
  GetFaceLivenessSessionResultsCommand,
  IndexFacesCommand,
  RekognitionClient,
  SearchFacesByImageCommand,
} from "@aws-sdk/client-rekognition";

import type {
  FaceEnrolRequest,
  FaceEnrolResult,
  FaceFailureReason,
  FaceProbe,
  FaceProvider,
  FaceVerifyRequest,
  FaceVerifyResult,
} from "@/lib/verification/face/provider";

/**
 * AWS Rekognition adapter.
 *
 * WHY THIS VENDOR, FOR THIS SYSTEM
 * --------------------------------
 * 1. Face Liveness is purpose-built for "is a real person in front of the camera right
 *    now" — the requirement most alternatives simply do not meet. Plenty of libraries match
 *    faces well and have no liveness at all, which would let a printed photo earn a day's
 *    attendance.
 * 2. Face Liveness runs in ap-south-1 (Mumbai), so students' biometric data stays in India.
 *    For a college holding biometrics under the DPDP Act that is the difference between a
 *    defensible choice and an awkward conversation.
 * 3. The flow is server-authoritative by construction: THIS server creates the session, the
 *    browser only performs the challenge against it, and THIS server fetches the verdict
 *    and the reference frame straight from AWS. The browser never carries a result and
 *    never uploads an image to us.
 *
 * WHERE THE BIOMETRIC LIVES
 * -------------------------
 * In a Rekognition Collection, not in our database. We store only the FaceId — an opaque
 * reference — in face_templates.embedding. That is why FaceProvider.deleteTemplate exists:
 * withdrawing consent must call DeleteFaces, or AWS keeps the face vector after the student
 * has said no.
 *
 * THRESHOLDS
 * ----------
 * The defaults below are STARTING POINTS, not settled values. They must be tuned against
 * real captures from the actual lecture halls before this is trusted with anyone's
 * attendance, because the two failure modes are not symmetric:
 *   - a false accept means somebody else earns your attendance;
 *   - a false reject means you lose time you actually earned, while standing in the room.
 * Both are bad; only one is detectable from the data. Start strict and loosen with evidence.
 */

const DEFAULT_REGION = "ap-south-1";
const DEFAULT_COLLECTION = "ivb-students";

/** Rekognition similarity is 0–100. AWS suggests 99 for high-assurance identity work. */
const DEFAULT_MATCH_THRESHOLD = 95;

/** Face Liveness confidence is 0–100. */
const DEFAULT_LIVENESS_THRESHOLD = 80;

function config() {
  return {
    region: process.env.AWS_REGION?.trim() || DEFAULT_REGION,
    collectionId: process.env.IVB_FACE_AWS_COLLECTION_ID?.trim() || DEFAULT_COLLECTION,
    matchThreshold: numberFromEnv("IVB_FACE_MATCH_THRESHOLD", DEFAULT_MATCH_THRESHOLD),
    livenessThreshold: numberFromEnv("IVB_FACE_LIVENESS_THRESHOLD", DEFAULT_LIVENESS_THRESHOLD),
  };
}

function numberFromEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 && value <= 100 ? value : fallback;
}

let client: RekognitionClient | null = null;
let collectionReady = false;

function rekognition(): RekognitionClient {
  // Credentials come from the standard AWS provider chain (environment, or an instance
  // role in production). They are never read into application code, and never travel under
  // a NEXT_PUBLIC_ name — src/lib/env.ts refuses to start if one appears.
  client ??= new RekognitionClient({ region: config().region });
  return client;
}

/** Created on first use so deployment is one environment variable, not a runbook step. */
async function ensureCollection(): Promise<void> {
  if (collectionReady) return;
  try {
    await rekognition().send(new CreateCollectionCommand({ CollectionId: config().collectionId }));
  } catch (error) {
    // Already there is the expected steady state, not a problem.
    if ((error as { name?: string }).name !== "ResourceAlreadyExistsException") throw error;
  }
  collectionReady = true;
}

/* ---------------------------------------------------------------------------
   Turning a probe into bytes the server obtained itself
   --------------------------------------------------------------------------- */

interface ResolvedProbe {
  bytes: Uint8Array;
  /** null when the probe was a plain image and no liveness was assessed. */
  livenessScore: number | null;
}

async function resolveProbe(
  probe: FaceProbe,
): Promise<ResolvedProbe | { error: FaceFailureReason; detail?: string }> {
  if (probe.kind === "images") {
    const first = probe.images[0];
    if (!first) return { error: "NO_FACE_DETECTED", detail: "No image supplied." };
    return { bytes: new Uint8Array(first.data), livenessScore: null };
  }

  // The reference frame is fetched FROM AWS using a session this server created. The
  // browser performed the challenge but never handed us pixels or a verdict.
  const result = await rekognition().send(
    new GetFaceLivenessSessionResultsCommand({ SessionId: probe.sessionId }),
  );

  if (result.Status === "EXPIRED") return { error: "SESSION_EXPIRED" };
  if (result.Status !== "SUCCEEDED") {
    return { error: "LIVENESS_FAILED", detail: `Liveness session status ${result.Status}.` };
  }

  const bytes = result.ReferenceImage?.Bytes;
  if (!bytes) return { error: "PROVIDER_ERROR", detail: "Liveness session returned no reference image." };

  return { bytes: new Uint8Array(bytes), livenessScore: result.Confidence ?? null };
}

/* ---------------------------------------------------------------------------
   The adapter
   --------------------------------------------------------------------------- */

export function rekognitionProvider(): FaceProvider {
  return {
    name: "aws-rekognition",
    // Rekognition versions its own face model; the real one is recorded per enrolment from
    // the IndexFaces response. This is the fallback label.
    modelVersion: "rekognition-collection",
    supportsLiveness: true,

    async beginLiveness() {
      try {
        const session = await rekognition().send(
          new CreateFaceLivenessSessionCommand({
            // Audit images are extra frames of a student's face, retained by AWS. We do not
            // need them, and not collecting them is the smaller footprint.
            Settings: { AuditImagesLimit: 0 },
          }),
        );

        if (!session.SessionId) return { error: "PROVIDER_ERROR" as const };
        return { sessionId: session.SessionId };
      } catch (error) {
        console.error("[ivb] Rekognition CreateFaceLivenessSession failed", error);
        return { error: "PROVIDER_ERROR" as const };
      }
    },

    async enrol(request: FaceEnrolRequest): Promise<FaceEnrolResult> {
      try {
        await ensureCollection();

        const resolved = await resolveProbe(request.source);
        if ("error" in resolved) return { ok: false, reason: resolved.error, detail: resolved.detail };

        // Enrolling from a liveness reference frame is the stronger path: it makes it much
        // harder to register a photograph of somebody else as your own face.
        if (request.source.kind === "liveness_session") {
          const threshold = config().livenessThreshold;
          if ((resolved.livenessScore ?? 0) < threshold) {
            return { ok: false, reason: "LIVENESS_FAILED" };
          }
        }

        const indexed = await rekognition().send(
          new IndexFacesCommand({
            CollectionId: config().collectionId,
            Image: { Bytes: resolved.bytes },
            // Ties the stored vector back to a student without storing a name at AWS.
            ExternalImageId: request.studentId,
            MaxFaces: 1,
            QualityFilter: "AUTO",
            DetectionAttributes: [],
          }),
        );

        const record = indexed.FaceRecords?.[0];

        if (!record?.Face?.FaceId) {
          const rejected = indexed.UnindexedFaces?.[0];
          if (rejected) {
            return {
              ok: false,
              reason: "POOR_QUALITY",
              detail: rejected.Reasons?.join(", "),
            };
          }
          return { ok: false, reason: "NO_FACE_DETECTED" };
        }

        // More than one face in frame is ambiguous, and we have just indexed one of them.
        // Remove it and refuse rather than guess which person is the student.
        if ((indexed.FaceRecords?.length ?? 0) > 1) {
          await rekognition().send(
            new DeleteFacesCommand({
              CollectionId: config().collectionId,
              FaceIds: indexed.FaceRecords!.map((r) => r.Face!.FaceId!).filter(Boolean),
            }),
          );
          return { ok: false, reason: "MULTIPLE_FACES" };
        }

        return {
          ok: true,
          // The template is the FaceId, not a vector: the biometric itself stays in the
          // Rekognition collection. deleteTemplate() is what removes it.
          template: Buffer.from(record.Face.FaceId, "utf8"),
          modelVersion: indexed.FaceModelVersion ?? "rekognition-collection",
          quality: record.FaceDetail?.Confidence ?? null,
        };
      } catch (error) {
        console.error("[ivb] Rekognition enrol failed", error);
        return { ok: false, reason: "PROVIDER_ERROR" };
      }
    },

    async verify(request: FaceVerifyRequest): Promise<FaceVerifyResult> {
      try {
        const { collectionId, matchThreshold, livenessThreshold } = config();

        const resolved = await resolveProbe(request.probe);
        if ("error" in resolved) return { ok: false, reason: resolved.error, detail: resolved.detail };

        if (request.requireLiveness) {
          // A probe with no liveness assessment cannot satisfy a requirement for one.
          // Failing closed here is the whole point of asking.
          if (resolved.livenessScore === null) {
            return { ok: false, reason: "LIVENESS_FAILED", detail: "No liveness assessment available." };
          }
          if (resolved.livenessScore < livenessThreshold) {
            return { ok: false, reason: "LIVENESS_FAILED" };
          }
        }

        const expectedFaceId = request.template.toString("utf8");

        const search = await rekognition().send(
          new SearchFacesByImageCommand({
            CollectionId: collectionId,
            Image: { Bytes: resolved.bytes },
            FaceMatchThreshold: matchThreshold,
            MaxFaces: 5,
          }),
        );

        if (!search.FaceMatches || search.FaceMatches.length === 0) {
          return {
            ok: true,
            match: false,
            matchScore: 0,
            livenessScore: resolved.livenessScore,
            modelVersion: search.FaceModelVersion ?? "rekognition-collection",
          };
        }

        // It is not enough that SOME enrolled face matched — it must be THIS student's.
        // Searching a shared collection and accepting any hit would mark the wrong person
        // present, which is precisely the failure this check exists to prevent.
        const mine = search.FaceMatches.find((candidate) => candidate.Face?.FaceId === expectedFaceId);
        const similarity = mine?.Similarity ?? 0;

        return {
          ok: true,
          match: Boolean(mine) && similarity >= matchThreshold,
          matchScore: similarity,
          livenessScore: resolved.livenessScore,
          modelVersion: search.FaceModelVersion ?? "rekognition-collection",
        };
      } catch (error) {
        console.error("[ivb] Rekognition verify failed", error);
        return { ok: false, reason: "PROVIDER_ERROR" };
      }
    },

    async deleteTemplate(template: Buffer): Promise<void> {
      // This is what makes "withdraw consent" mean something. Without it, AWS keeps the
      // face vector after the student has said no.
      await rekognition().send(
        new DeleteFacesCommand({
          CollectionId: config().collectionId,
          FaceIds: [template.toString("utf8")],
        }),
      );
    },
  };
}
