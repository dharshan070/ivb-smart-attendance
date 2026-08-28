import { describe, expect, it } from "vitest";

import { isHandheldUserAgent } from "@/lib/auth/mobile";

/**
 * The phone check, and its limits, written down as assertions.
 *
 * These tests are as much documentation as verification: the last three describe what this
 * check CANNOT do, so that nobody later reads a passing suite as proof it is a security
 * control. It is not. It stops a class opening the site on the lab desktops.
 */

const PHONES = [
  // Android Chrome
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36",
  // iPhone Safari
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Mobile/15E148 Safari/604.1",
  // Android Firefox
  "Mozilla/5.0 (Android 14; Mobile; rv:121.0) Gecko/121.0 Firefox/121.0",
  // Samsung Internet
  "Mozilla/5.0 (Linux; Android 13; SAMSUNG SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/23.0 Chrome/115.0.0.0 Mobile Safari/537.36",
  // Older iPad that still announces itself
  "Mozilla/5.0 (iPad; CPU OS 12_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/12.1 Mobile/15E148 Safari/604.1",
  // Opera Mini, still common on cheap handsets
  "Opera/9.80 (Android; Opera Mini/36.2.2254/119.132; U; en) Presto/2.12.423 Version/12.16",
];

const DESKTOPS = [
  // Windows Chrome — the lab machines this setting exists for
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  // macOS Safari
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Safari/605.1.15",
  // Linux Firefox
  "Mozilla/5.0 (X11; Linux x86_64; rv:121.0) Gecko/20100101 Firefox/121.0",
  // Windows Edge
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 Edg/120.0.0.0",
];

describe("telling a phone from a desktop", () => {
  it("accepts the handsets students actually carry", () => {
    for (const agent of PHONES) {
      expect(isHandheldUserAgent(agent), agent.slice(0, 50)).toBe(true);
    }
  });

  it("turns away the desktops the setting exists to exclude", () => {
    for (const agent of DESKTOPS) {
      expect(isHandheldUserAgent(agent), agent.slice(0, 50)).toBe(false);
    }
  });

  it("fails CLOSED when there is no User-Agent at all", () => {
    // A stripped or absent header is a script, not a phone. A setting that refuses desktops
    // must not be satisfied by sending nothing.
    expect(isHandheldUserAgent(null)).toBe(false);
    expect(isHandheldUserAgent(undefined)).toBe(false);
    expect(isHandheldUserAgent("")).toBe(false);
    expect(isHandheldUserAgent("   ")).toBe(false);
  });

  it("does not match a desktop that merely mentions a phone word in passing", () => {
    // "Mobile" appears inside plenty of strings that are not handhelds. The match is on
    // whole words and known tokens rather than a bare substring.
    expect(isHandheldUserAgent("SomeCrawler/1.0 (+https://example.com/Androidology)")).toBe(false);
    expect(isHandheldUserAgent("Mozilla/5.0 MobileTestingFramework/2.1")).toBe(false);
  });

  /* ---- What this check CANNOT do. Documented, not lamented. ------------- */

  it("is defeated by a browser that says it is a phone, and that is expected", () => {
    // Chrome's device emulation sends exactly this. Two clicks from any desktop.
    const emulated =
      "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36";

    expect(isHandheldUserAgent(emulated)).toBe(true);

    // This is not a bug to fix here. It is why the setting's own description calls itself a
    // guard against the casual case, and why identity assurance is FACE's job.
  });

  it("treats a modern iPad as a desktop, because it reports itself as a Mac", () => {
    // iPadOS 13+ default. There is no reliable server-side way to tell this from a MacBook,
    // and a client-supplied "I am a tablet" flag would be self-certification.
    const modernIpad =
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Safari/605.1.15";

    expect(isHandheldUserAgent(modernIpad)).toBe(false);
  });
});
