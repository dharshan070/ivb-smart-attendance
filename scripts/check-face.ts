/**
 * Does the configured face provider actually answer us?
 *
 *   IVB_FACE_PROVIDER=facepp npm run check:face
 *
 * WHAT THIS PROVES, AND WHAT IT DOES NOT.
 *
 * It sends one deliberately faceless image and reads what comes back. A refusal that names
 * the IMAGE — no face, too small, poor quality — proves the credentials authenticated, the
 * endpoint is reachable, and the adapter maps vendor errors correctly. That is the whole
 * point: it is the difference between "the provider said no" and "we never reached the
 * provider", which look identical from the outside and mean completely different things.
 *
 * It does NOT prove a face matches, because that needs a real face. See the skipped
 * acceptance test in tests/acceptance.test.ts.
 *
 * No face is uploaded by this script. The image is a 1x1 pixel.
 */

import { config } from "dotenv";

config({ path: ".env.local" });

import { faceProvider, faceProviderName, isFaceEnabled } from "../src/lib/verification/face/provider";

/** A valid 1x1 JPEG. Contains no person, and is far too small to contain one. */
const BLANK_JPEG_BASE64 =
  "/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4n" +
  "ICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/E" +
  "ABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==";

async function main() {
  console.log(`\n  Provider   ${faceProviderName()}`);

  if (!isFaceEnabled()) {
    console.log("\n  IVB_FACE_PROVIDER is \"none\", so nothing is connected and nothing to check.");
    console.log("  Face-required lectures currently fail CLOSED, which is the correct state.\n");
    return;
  }

  const provider = await faceProvider();
  if (!provider) throw new Error("isFaceEnabled() said yes but no adapter was constructed.");

  console.log(`  Model      ${provider.modelVersion}`);
  console.log(`  Liveness   ${provider.supportsLiveness ? "supported" : "NOT supported by this adapter"}`);

  const started = Date.now();
  const result = await provider.enrol({
    // A uuid that belongs to nobody. Nothing is written to our database by this call.
    studentId: "00000000-0000-0000-0000-000000000000",
    source: {
      kind: "images",
      images: [{ data: Buffer.from(BLANK_JPEG_BASE64, "base64"), mimeType: "image/jpeg" }],
    },
  });
  const took = Date.now() - started;

  if (result.ok) {
    // Genuinely surprising: a 1x1 blank should never enrol. Worth failing loudly rather
    // than celebrating, because it would mean the adapter is not looking at the image.
    console.log(`\n  FAIL  a blank 1x1 image ENROLLED in ${took}ms. That should be impossible.\n`);
    process.exitCode = 1;
    return;
  }

  const reachedVendor = result.reason !== "NOT_CONFIGURED" && result.reason !== "PROVIDER_ERROR";

  console.log(`\n  Reply      ${result.reason}${result.detail ? ` — ${result.detail}` : ""}`);
  console.log(`  Round trip ${took}ms`);

  if (reachedVendor) {
    console.log("\n  PASS: the provider authenticated and judged the image.");
    console.log("  Credentials, endpoint and error mapping all work.\n");
    return;
  }

  console.log("\n  FAIL: we did not reach the provider, or it refused our credentials.");
  console.log("  Check IVB_FACEPP_API_KEY and IVB_FACEPP_API_SECRET.\n");
  process.exitCode = 1;
}

main().catch((error) => {
  console.error("\n  Check failed:", error instanceof Error ? error.message : error, "\n");
  process.exit(1);
});
