import { describe, expect, it, vi } from "vitest";

/**
 * The capture geometry.
 *
 * This is the part of the camera component that can be wrong QUIETLY. A face squashed by a
 * bad aspect ratio still encodes, still posts, still gets compared — and just fails to
 * match, which reaches the student as "the system does not recognise me" rather than as an
 * error anyone would go looking for.
 *
 * The DOM half (getUserMedia, canvas, track teardown) is not covered here: it needs a real
 * browser, and a jsdom stub of the media APIs would only be asserting my own mock.
 */

// The component imports client-side UI. Nothing under test touches it.
vi.doMock("@/components/ui", () => ({
  Button: () => null,
  Icon: () => null,
  cx: (...values: unknown[]) => values.filter(Boolean).join(" "),
}));

const { fitWithin } = await import("@/components/face/CameraCapture");

const LONG_EDGE = 720;

describe("fitting a capture inside the long edge", () => {
  it("caps the long side at 720 and keeps the aspect ratio", () => {
    // A typical front camera, landscape.
    expect(fitWithin(1280, 960)).toEqual({ width: 720, height: 540 });
    // 4:3 preserved.
    expect(720 / 540).toBeCloseTo(1280 / 960, 5);
  });

  it("uses the LONG side, whichever way the phone is held", () => {
    // Portrait. The bug this guards against is capping width regardless of orientation,
    // which leaves a portrait photo far larger than intended.
    const portrait = fitWithin(1080, 1920);
    expect(Math.max(portrait.width, portrait.height)).toBe(LONG_EDGE);
    expect(portrait).toEqual({ width: 405, height: 720 });

    const landscape = fitWithin(1920, 1080);
    expect(Math.max(landscape.width, landscape.height)).toBe(LONG_EDGE);
    expect(landscape).toEqual({ width: 720, height: 405 });
  });

  it("never scales a small capture up", () => {
    // Enlarging adds bytes and no detail, and would make a poor-quality frame look like a
    // better one to the provider.
    expect(fitWithin(320, 240)).toEqual({ width: 320, height: 240 });
    expect(fitWithin(700, 700)).toEqual({ width: 700, height: 700 });
  });

  it("leaves a capture already at the limit alone", () => {
    expect(fitWithin(720, 720)).toEqual({ width: 720, height: 720 });
    expect(fitWithin(720, 480)).toEqual({ width: 720, height: 480 });
  });

  it("handles a square and an extreme ratio without collapsing a side to zero", () => {
    expect(fitWithin(4000, 4000)).toEqual({ width: 720, height: 720 });

    // A panorama would round the short side to 0 without the floor, and a 0-height canvas
    // throws on toDataURL in some browsers.
    const wide = fitWithin(8000, 100);
    expect(wide.width).toBe(720);
    expect(wide.height).toBeGreaterThanOrEqual(1);
  });

  it("survives a video element that has no frame yet", () => {
    // videoWidth is 0 until the first frame arrives. A 0x0 canvas is not a valid capture.
    expect(fitWithin(0, 0)).toEqual({ width: 1, height: 1 });
    expect(fitWithin(Number.NaN, Number.NaN)).toEqual({ width: 1, height: 1 });
  });

  it("respects a caller-supplied limit", () => {
    expect(fitWithin(1280, 960, 320)).toEqual({ width: 320, height: 240 });
  });
});
