import "server-only";

import { z } from "zod";

import type { FaceImage, FaceProbe } from "@/lib/verification/face/provider";

/**
 * How a route accepts a probe.
 *
 * Two shapes, and the difference matters:
 *
 *   { session_id } — the strong one. The server created the session, the browser only
 *   performed the challenge, and the server fetches the verdict and the reference frame
 *   from the vendor itself. No pixels and no verdict travel from the browser.
 *
 *   { images }     — the weak one, for adapters with no liveness flow. The caller is
 *   trusting bytes a browser sent, which is why any lecture requiring liveness will refuse
 *   a probe of this shape.
 */
export const ProbeInput = z.union([
  z.object({ session_id: z.string().min(1).max(200) }),
  z.object({ images: z.array(z.string().min(1).max(4_000_000)).min(1).max(5) }),
]);

export type ProbeInput = z.infer<typeof ProbeInput>;

export function toProbe(input: ProbeInput): FaceProbe {
  if ("session_id" in input) {
    return { kind: "liveness_session", sessionId: input.session_id };
  }
  return { kind: "images", images: input.images.map(decodeDataUrl) };
}

/**
 * "data:image/jpeg;base64,…" -> bytes.
 *
 * The result is passed to the provider and dropped when the request ends. It is never
 * written to the database, to a log, or to disk.
 */
export function decodeDataUrl(value: string): FaceImage {
  const match = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(value.trim());
  if (!match) {
    throw new Error("Unsupported image encoding.");
  }
  return { mimeType: match[1]!, data: Buffer.from(match[2]!, "base64") };
}

/** Plain-language versions of the provider's failure reasons, for a student to read. */
export function faceFailureMessage(reason: string): string {
  switch (reason) {
    case "NO_FACE_DETECTED":
      return "We could not find a face. Try again in better light, looking straight at the camera.";
    case "MULTIPLE_FACES":
      return "There is more than one face in shot. Try again with only you in frame.";
    case "POOR_QUALITY":
      return "That was too blurry or too dark to use. Try again in better light.";
    case "LIVENESS_FAILED":
      return "We could not confirm a real person was in front of the camera. Try again, and follow the prompts on screen.";
    case "SESSION_EXPIRED":
      return "That check took too long. Start it again.";
    case "PROVIDER_BUSY":
      return "The face service is busy right now. Wait a few seconds and try again — this is not a problem with your face.";
    case "NO_MATCH":
      return "That did not match your registered face. Try again, and if it keeps happening ask the department office to re-register you.";

    // OUR FAULT, AND THE COPY HAS TO SAY SO.
    //
    // These two used to fall through to the default below — which told a student to try
    // again and then go to the department office. Both halves were wrong: retrying cannot
    // work, and nobody in the office can fix a server credential. It is the same mistake
    // PROVIDER_BUSY was carefully written to avoid, and it stayed hidden until face
    // verification was switched on in production against credentials that did not work.
    case "NOT_CONFIGURED":
      return "Face checks are not working right now — this is a problem with our setup, not with you or your photo. Tell the faculty; there is nothing you can do from here, and nothing to fix at the department office.";
    case "PROVIDER_ERROR":
      return "The face service could not be reached. This is on us, not you. Wait a moment and try again — if it keeps happening, tell the faculty.";

    default:
      return "That did not work. Try again, or ask the department office for help.";
  }
}
