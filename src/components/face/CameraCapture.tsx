"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { Button, Icon, cx } from "@/components/ui";

/**
 * Taking the photos a face check is made of.
 *
 * TWO FRAMES, ABOUT 1.5s APART, with a prompt to move in between. That gap is the whole
 * liveness story: two frames that are pixel-for-pixel alike are a photograph being held up
 * to the lens. It defeats a printed photo. It does NOT defeat a video replay, and nothing
 * in this component should ever be described as if it did — Face++ silent liveness is a
 * paid SDK we are not using.
 *
 * WHAT LEAVES THIS COMPONENT: two JPEG data URLs, handed to the caller, which posts them
 * and drops them. Nothing is written to localStorage, IndexedDB, or a hidden input. The
 * server compares and discards; see the face provider contract.
 *
 * THE CAMERA LIGHT MUST GO OUT. Every path — success, failure, unmount, a student
 * navigating away mid-capture — runs stopCamera(). A component that leaves a track live
 * leaves a green light on someone's phone and is indistinguishable from spyware.
 */

/** Long edge in pixels. Big enough for a face match, small enough to post over campus Wi-Fi. */
const LONG_EDGE = 720;
const JPEG_QUALITY = 0.85;

/** Long enough for a person to actually move, short enough that nobody wanders off. */
const FRAME_GAP_MS = 1500;

export interface CapturedFrames {
  /** JPEG data URLs. */
  images: string[];
  /**
   * True only for two frames taken from the live camera.
   *
   * False for the file fallback, which is a single still and cannot support a two-frame
   * challenge. The caller must not present a false value as if it were a liveness check.
   */
  liveness: boolean;
}

type Phase = "idle" | "starting" | "ready" | "capturing" | "denied" | "unavailable";

export function CameraCapture({
  onCapture,
  busy = false,
  actionLabel,
  helpText,
}: {
  onCapture: (frames: CapturedFrames) => void | Promise<void>;
  busy?: boolean;
  actionLabel: string;
  helpText?: string;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [prompt, setPrompt] = useState<string | null>(null);

  const stopCamera = useCallback(() => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
  }, []);

  // Unmount is one of the ways a capture ends. Releasing the device here is what stops a
  // student navigating away mid-capture from leaving their camera running.
  useEffect(() => stopCamera, [stopCamera]);

  async function startCamera() {
    setError(null);
    setPrompt(null);

    // getUserMedia exists only in a secure context. On plain http over a LAN — which is
    // exactly how someone tests this from their phone — it is simply absent, and saying so
    // is more use than "could not start camera".
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      setPhase("unavailable");
      setError(
        window.isSecureContext === false
          ? "The camera needs a secure connection (https). Open the site by its https address, or use the photo option below."
          : "This browser will not give a web page camera access. Use the photo option below.",
      );
      return;
    }

    setPhase("starting");

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 960 } },
        audio: false,
      });

      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => {});
      }
      setPhase("ready");
    } catch (cause) {
      stopCamera();
      const name = cause instanceof DOMException ? cause.name : "";

      if (name === "NotAllowedError" || name === "SecurityError") {
        setPhase("denied");
        setError(
          "Camera access was refused. Allow it for this site in your browser settings, or use the photo option below.",
        );
      } else if (name === "NotFoundError" || name === "OverconstrainedError") {
        setPhase("unavailable");
        setError("No camera was found on this device. Use the photo option below.");
      } else if (name === "NotReadableError") {
        setPhase("unavailable");
        setError("Another app is using the camera. Close it and try again.");
      } else {
        setPhase("unavailable");
        setError("The camera would not start. Use the photo option below.");
      }
    }
  }

  function grabFrame(): string | null {
    const video = videoRef.current;
    if (!video || !video.videoWidth) return null;
    return toJpegDataUrl(video, video.videoWidth, video.videoHeight);
  }

  async function capture() {
    setPhase("capturing");
    setError(null);

    try {
      setPrompt("Hold still…");
      const first = grabFrame();

      // The prompt is the point. Two identical frames are a photograph being held up; asking
      // for a small movement is what makes the pair mean anything at all.
      setPrompt("Now turn your head slightly…");
      await new Promise((resolve) => setTimeout(resolve, FRAME_GAP_MS));
      const second = grabFrame();

      if (!first || !second) {
        setError("The camera did not produce a usable picture. Try again.");
        setPhase("ready");
        setPrompt(null);
        return;
      }

      // Release the device BEFORE the upload. The photos are already in memory, and holding
      // the camera open across a slow network request is how the light stays on.
      stopCamera();
      setPhase("idle");
      setPrompt(null);

      await onCapture({ images: [first, second], liveness: true });
    } catch {
      setError("Something went wrong taking the picture. Try again.");
      setPhase("ready");
      setPrompt(null);
    }
  }

  /** The fallback: one still, from the OS camera app or the photo library. */
  async function onFileChosen(file: File | undefined) {
    if (!file) return;
    setError(null);

    try {
      const dataUrl = await fileToJpegDataUrl(file);
      // liveness: false, and honestly so. One still cannot support a two-frame challenge.
      await onCapture({ images: [dataUrl], liveness: false });
    } catch {
      setError("That file could not be read as a photo. Try again.");
    } finally {
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  const live = phase === "ready" || phase === "capturing" || phase === "starting";

  return (
    <div className="flex flex-col gap-md">
      {helpText && <p className="text-body-md text-on-surface-variant">{helpText}</p>}

      <div
        className={cx(
          "relative aspect-[4/3] w-full overflow-hidden rounded-card border border-hairline bg-background",
          !live && "flex items-center justify-center",
        )}
      >
        <video
          ref={videoRef}
          playsInline
          muted
          autoPlay
          aria-label="Camera preview"
          className={cx(
            "h-full w-full object-cover",
            // Mirrored for the PREVIEW only, because an unmirrored selfie feels wrong to
            // move in front of. The captured frames are drawn from the video element
            // itself and are not flipped — the provider sees the real orientation.
            "-scale-x-100",
            live ? "block" : "hidden",
          )}
        />

        {!live && (
          <div className="flex flex-col items-center gap-sm p-lg text-center">
            <Icon name="photo_camera" size={32} className="text-outline" />
            <span className="text-body-md text-on-surface-variant">
              The camera is off. It turns on when you start, and off again as soon as the
              photos are taken.
            </span>
          </div>
        )}

        {prompt && (
          <p
            aria-live="polite"
            className="absolute inset-x-0 bottom-0 bg-background/80 px-md py-sm text-center text-body-lg text-on-surface"
          >
            {prompt}
          </p>
        )}
      </div>

      {error && (
        <p role="alert" className="flex items-start gap-sm text-body-md text-error">
          <Icon name="error" size={16} className="mt-0.5 shrink-0" />
          {error}
        </p>
      )}

      <div className="flex flex-wrap gap-sm">
        {phase === "ready" || phase === "capturing" ? (
          <>
            <Button type="button" onClick={() => void capture()} disabled={busy || phase === "capturing"}>
              {busy ? "Sending…" : phase === "capturing" ? "Taking two photos…" : actionLabel}
            </Button>
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                stopCamera();
                setPhase("idle");
                setPrompt(null);
              }}
              disabled={phase === "capturing"}
            >
              Turn the camera off
            </Button>
          </>
        ) : (
          <Button type="button" onClick={() => void startCamera()} disabled={busy || phase === "starting"}>
            <Icon name="photo_camera" size={16} />
            {phase === "starting" ? "Starting…" : "Use the camera"}
          </Button>
        )}
      </div>

      {/* ---- The fallback, always available ------------------------------- */}
      <div className="flex flex-col gap-xs border-t border-hairline pt-md">
        <label
          className={cx(
            "inline-flex w-fit cursor-pointer items-center gap-sm rounded-control border border-hairline px-md py-sm text-label-caps uppercase text-on-surface transition-colors hover:bg-surface-raised",
            busy && "pointer-events-none opacity-40",
          )}
        >
          <Icon name="add_a_photo" size={16} />
          Take one photo instead
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            capture="user"
            className="sr-only"
            onChange={(event) => void onFileChosen(event.target.files?.[0])}
          />
        </label>
        <p className="text-body-md text-on-surface-variant">
          For a browser that will not give this page the camera. It sends a single picture,
          so it cannot do the two-photo check — a lecture that requires one will refuse it.
        </p>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------------------
   Pixels
   --------------------------------------------------------------------------- */

/**
 * The target size for a capture: no more than `longEdge` on its long side, aspect ratio
 * kept, never scaled UP.
 *
 * Pulled out and exported because it is the part that can be wrong quietly. Getting the
 * long edge the wrong way round on a portrait phone photo produces a squashed face that
 * still posts, still gets compared, and just quietly fails to match — which looks to a
 * student exactly like "the system does not recognise me".
 */
export function fitWithin(
  naturalWidth: number,
  naturalHeight: number,
  longEdge: number = LONG_EDGE,
): { width: number; height: number } {
  const longest = Math.max(naturalWidth, naturalHeight);

  // A source with no dimensions yet — a video element before its first frame — must not
  // become a 0x0 canvas, which throws on toDataURL in some browsers.
  if (!Number.isFinite(longest) || longest <= 0) return { width: 1, height: 1 };

  // Never upscale. Enlarging a small capture adds bytes and no detail.
  const scale = Math.min(1, longEdge / longest);

  return {
    width: Math.max(1, Math.round(naturalWidth * scale)),
    height: Math.max(1, Math.round(naturalHeight * scale)),
  };
}

/**
 * Draw a source onto a canvas at no more than LONG_EDGE on its long side, as JPEG.
 *
 * Downscaling here rather than server-side is deliberate: a modern phone camera produces
 * several megabytes, the student is on shared campus Wi-Fi, and the provider gains nothing
 * from the extra pixels. Smaller also means less of a face travelling over the network.
 */
function toJpegDataUrl(
  source: CanvasImageSource,
  naturalWidth: number,
  naturalHeight: number,
): string {
  const { width, height } = fitWithin(naturalWidth, naturalHeight);

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;

  const context = canvas.getContext("2d");
  if (!context) throw new Error("No 2d context.");

  context.drawImage(source, 0, 0, width, height);
  return canvas.toDataURL("image/jpeg", JPEG_QUALITY);
}

async function fileToJpegDataUrl(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new Error("Could not decode that image."));
      element.src = url;
    });

    return toJpegDataUrl(image, image.naturalWidth, image.naturalHeight);
  } finally {
    // Release the blob whatever happened, or the picture stays in memory for the life of
    // the page.
    URL.revokeObjectURL(url);
  }
}
