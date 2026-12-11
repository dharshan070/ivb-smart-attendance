import { readFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The native layer, held to the promises it made.
 *
 * Two kinds of check live here, and the second kind is the more valuable one.
 *
 * The first is ordinary: the bridge must be completely inert in a browser, because the
 * standing requirement is that the website keeps working exactly as it does today. A test
 * that only proved the native path works would say nothing about the ninety-nine percent of
 * sessions that never see an APK.
 *
 * The second reads the Kotlin and the manifest as text and asserts the properties that make
 * this feature honest — no boot receiver, no exported service, no duration arithmetic, no
 * queued heartbeats. Those cannot be unit-tested by running them: "attendance does not resume
 * after a reboot" is proved by the ABSENCE of code, and absence is exactly what a normal test
 * cannot observe. Reading the source is the only way to notice when someone adds it back.
 */

const ANDROID = join(process.cwd(), "android", "app", "src", "main");

/**
 * Comments are stripped before any of these assertions run.
 *
 * The manifest documents the ABSENCE of a boot receiver by naming the thing it does not
 * declare, and the service explains at length why it queues nothing. Both are exactly the
 * prose a reader needs and exactly the words a naive grep trips over — so these helpers make
 * the tests read the code and ignore the explanation, which is what they were always meant
 * to be checking.
 */
function codeOnly(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    // Line comments, but not the `//` inside a `https://` literal.
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

function xmlCode(source: string): string {
  return source.replace(/<!--[\s\S]*?-->/g, " ");
}

function kotlin(name: string): string {
  return codeOnly(
    readFileSync(join(ANDROID, "java", "edu", "ivb", "attendance", name), "utf8"),
  );
}

function manifest(): string {
  return xmlCode(readFileSync(join(ANDROID, "AndroidManifest.xml"), "utf8"));
}

/* ===========================================================================
   The bridge is inert on the web
   =========================================================================== */

describe("the native bridge in a browser", () => {
  beforeEach(() => {
    vi.resetModules();
    // jsdom is not configured for this project, so the browser is simulated with the two
    // globals the bridge actually looks at.
    vi.stubGlobal("window", {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.doUnmock("@capacitor/core");
  });

  it("reports that it is not a native shell when the runtime global is absent", async () => {
    const { isNativeShell } = await import("@/lib/native/bridge");
    expect(await isNativeShell()).toBe(false);
  });

  it("does nothing, and throws nothing, when asked to start or stop on the web", async () => {
    const { startNativeHeartbeat, stopNativeHeartbeat } = await import("@/lib/native/bridge");

    await expect(startNativeHeartbeat("11111111-1111-1111-1111-111111111111")).resolves.toBeUndefined();
    await expect(stopNativeHeartbeat()).resolves.toBeUndefined();
  });

  it("hands back no device id on the web, so the caller falls through to localStorage", async () => {
    const { nativeDeviceId } = await import("@/lib/native/bridge");
    expect(await nativeDeviceId()).toBeNull();
  });

  /**
   * The web must not pay for a feature it cannot use.
   *
   * The gate is the shell's injected `window.Capacitor`, checked BEFORE any import, so a
   * browser never fetches @capacitor/core at all. If someone later reorders those two steps
   * this test fails — which is the point, because the symptom in production would only ever
   * be a slightly slower sign-in that nobody would trace back here.
   */
  it("never imports @capacitor/core in a browser", async () => {
    let imported = false;
    vi.doMock("@capacitor/core", () => {
      imported = true;
      return { registerPlugin: () => ({}) };
    });

    const { isNativeShell, startNativeHeartbeat, nativeDeviceId, nativeWifiScan } = await import("@/lib/native/bridge");

    await isNativeShell();
    await startNativeHeartbeat("abc");
    await nativeDeviceId();
    expect(await nativeWifiScan()).toBeNull();

    expect(imported).toBe(false);
  });

  it("survives a shell whose runtime is present but broken", async () => {
    vi.stubGlobal("window", { Capacitor: { isNativePlatform: () => true } });
    vi.doMock("@capacitor/core", () => {
      throw new Error("module not found");
    });

    const { isNativeShell, startNativeHeartbeat, nativeDeviceId } = await import("@/lib/native/bridge");

    // Degrades to exactly the web behaviour rather than throwing into the session screen.
    expect(await isNativeShell()).toBe(false);
    expect(await nativeDeviceId()).toBeNull();
    await expect(startNativeHeartbeat("abc")).resolves.toBeUndefined();
  });
});

/* ===========================================================================
   The bridge inside the shell
   =========================================================================== */

describe("the native bridge inside the Android shell", () => {
  const calls: Array<[string, unknown]> = [];

  beforeEach(() => {
    vi.resetModules();
    calls.length = 0;

    vi.stubGlobal("window", { Capacitor: { isNativePlatform: () => true } });
    vi.doMock("@capacitor/core", () => ({
      registerPlugin: (name: string) => {
        calls.push(["registerPlugin", name]);
        if (name === "WifiScanner") return {
          scan: async () => ({ status: "fresh", results_updated: true, captured_at: Date.now(), scan_freshness_ms: 25, connected_ssid: "IVB_Wifi", connected_bssid: "5c:83:6c:50:ea:a0", wifi_connection_status: "connected", measurements: [] }),
        };
        return {
          start: async (options: { lectureId: string }) => {
            calls.push(["start", options.lectureId]);
            return { started: true };
          },
          stop: async () => {
            calls.push(["stop", null]);
            return { stopped: true };
          },
          getDeviceId: async () => ({ deviceId: "native-abc-123" }),
        };
      },
    }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.doUnmock("@capacitor/core");
  });

  it("registers the Attendance plugin and forwards the lecture id", async () => {
    const { startNativeHeartbeat, stopNativeHeartbeat } = await import("@/lib/native/bridge");

    await startNativeHeartbeat("11111111-1111-1111-1111-111111111111");
    await stopNativeHeartbeat();

    expect(calls).toEqual([
      ["registerPlugin", "Attendance"],
      ["start", "11111111-1111-1111-1111-111111111111"],
      ["stop", null],
    ]);
  });

  it("prefers the native device id", async () => {
    const { nativeDeviceId } = await import("@/lib/native/bridge");
    expect(await nativeDeviceId()).toBe("native-abc-123");
  });

  it("registers a separate foreground Wi-Fi scanner plugin", async () => {
    const { nativeWifiScan } = await import("@/lib/native/bridge");
    const result = await nativeWifiScan();
    expect(calls).toContainEqual(["registerPlugin", "WifiScanner"]);
    expect(result?.connected_ssid).toBe("IVB_Wifi");
  });
});

/* ===========================================================================
   Device identity: native preferred, browser retained, server untouched
   =========================================================================== */

describe("resolveDeviceId", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.doUnmock("@/lib/native/bridge");
    vi.resetModules();
  });

  it("uses the native id when the shell provides one", async () => {
    vi.resetModules();
    vi.doMock("@/lib/native/bridge", () => ({
      nativeDeviceId: async () => "native-1234-abcd",
    }));

    const { resolveDeviceId } = await import("@/lib/auth/device-id");
    expect(await resolveDeviceId()).toBe("native-1234-abcd");
  });

  it("falls back to the browser id when there is no shell", async () => {
    vi.resetModules();
    vi.doMock("@/lib/native/bridge", () => ({ nativeDeviceId: async () => null }));

    const store = new Map<string, string>([["ivb_device_id", "browser-9999"]]);
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => void store.set(key, value),
      },
      crypto: { randomUUID: () => "generated-0000" },
    });

    const { resolveDeviceId } = await import("@/lib/auth/device-id");
    expect(await resolveDeviceId()).toBe("browser-9999");
  });

  it("still returns null when neither source can supply an id", async () => {
    vi.resetModules();
    vi.doMock("@/lib/native/bridge", () => ({ nativeDeviceId: async () => null }));

    // Private browsing: touching localStorage throws.
    vi.stubGlobal("window", {
      get localStorage(): never {
        throw new Error("storage is not available");
      },
    });

    const { resolveDeviceId } = await import("@/lib/auth/device-id");
    // Null is a REFUSAL upstream, never a pass — the server answers DEVICE_UNIDENTIFIED.
    expect(await resolveDeviceId()).toBeNull();
  });
});

/* ===========================================================================
   Properties proved by reading the native source
   =========================================================================== */

describe("the Android manifest", () => {
  it("registers no boot receiver, so attendance cannot resume after a reboot", () => {
    const xml = manifest();

    expect(xml).not.toMatch(/RECEIVE_BOOT_COMPLETED/);
    expect(xml).not.toMatch(/BOOT_COMPLETED/);
    expect(xml).not.toMatch(/<receiver/);
  });

  it("keeps the heartbeat service private to this app", () => {
    const service = manifest().match(/<service[\s\S]*?<\/service>/)?.[0] ?? "";

    expect(service).toContain("AttendanceHeartbeatService");
    expect(service).toContain('android:exported="false"');
  });

  it("declares specialUse with the justification Google reviews", () => {
    const xml = manifest();

    expect(xml).toContain('android:foregroundServiceType="specialUse|dataSync"');
    expect(xml).toContain("FOREGROUND_SERVICE_SPECIAL_USE");
    expect(xml).toContain("PROPERTY_SPECIAL_USE_FGS_SUBTYPE");
  });

  it("declares scan permissions but no location foreground service", () => {
    const xml = manifest();

    expect(xml).not.toMatch(/FOREGROUND_SERVICE_LOCATION/);
    expect(xml).toContain("ACCESS_FINE_LOCATION");
    expect(xml).toContain("NEARBY_WIFI_DEVICES");
    expect(xml).toContain("ACCESS_WIFI_STATE");
    expect(xml).toContain("CHANGE_WIFI_STATE");
  });

  it("forbids plaintext traffic in the shipping manifest", () => {
    expect(manifest()).toContain('android:usesCleartextTraffic="false"');
  });

  it("keeps the device-binding id off Google's backup servers", () => {
    // Auto-backup would restore the binding id onto a NEW handset, defeating one student,
    // one device without anyone noticing.
    expect(manifest()).toContain('android:allowBackup="false"');
  });
});

describe("the heartbeat client", () => {
  const source = kotlin("HeartbeatClient.kt");

  it("sends no field that could describe a duration", () => {
    // The mirror of TAMPER_KEYS on the server: if the native layer ever starts sending one of
    // these, the request stops being a heartbeat and starts being a claim.
    for (const forbidden of [
      "verified_seconds",
      "duration",
      "minutes",
      "percentage\"",
      "threshold_reached",
      "start_time",
      "end_time",
      "last_heartbeat_at",
    ]) {
      expect(source.includes(`put("${forbidden}`)).toBe(false);
    }
  });

  it("sends only the lecture id and the audit-only clock", () => {
    const puts = [...source.matchAll(/\.put\("([a-z_]+)"/g)].map((match) => match[1]);
    expect(new Set(puts)).toEqual(new Set(["lecture_id", "client_clock"]));
  });

  it("refuses to follow redirects, so the cookie is never chased to another host", () => {
    expect(source).toContain("instanceFollowRedirects = false");
  });

  it("never persists the session cookie", () => {
    expect(source).not.toMatch(/SharedPreferences|putString|getSharedPreferences/);
  });

  it("reads its origin from the bundled config rather than hard-coding a second copy", () => {
    expect(source).toContain("capacitor.config.json");
    expect(source).not.toMatch(/https:\/\/ivb-/);
  });
});

describe("the heartbeat service", () => {
  const source = kotlin("AttendanceHeartbeatService.kt");

  it("beats on the same period the server tells the browser to use", () => {
    expect(source).toContain("PERIOD_SECONDS = 30L");
  });

  it("queues nothing — there is no buffer to flush on reconnect", () => {
    expect(source).not.toMatch(/pending|backlog|queue|ArrayDeque|LinkedList/i);
  });

  it("honours a deliberate force-close", () => {
    expect(source).toContain("onTaskRemoved");
  });

  it("implements the Android 15 foreground-service timeout", () => {
    expect(source).toContain("onTimeout");
  });

  it("asks the server before resuming after an OS restart", () => {
    expect(source).toContain("confirmStillLive");
    expect(source).toContain("client.status");
  });

  it("discards a stored session across a reboot", () => {
    expect(kotlin("SessionStore.kt")).toContain("bootMarker");
  });
});

describe("the Capacitor plugin", () => {
  const source = kotlin("AttendancePlugin.kt");

  it("exposes exactly three methods", () => {
    const methods = [...source.matchAll(/@PluginMethod\s+fun (\w+)/g)].map((match) => match[1]);
    expect(new Set(methods)).toEqual(new Set(["start", "stop", "getDeviceId"]));
  });

  it("never hands the session cookie back to JavaScript", () => {
    // getCookie would be the one call that could. flush() is fine: it writes, reads nothing.
    expect(source).not.toContain("getCookie");
  });
});

describe("the Wi-Fi trial scanner", () => {
  const source = kotlin("WifiScannerPlugin.kt");
  it("only starts a scan through the explicit plugin method and runtime permissions", () => {
    expect(source).toContain("@PluginMethod");
    expect(source).toContain("afterScanPermissions");
    expect(source).toContain("WifiManager.SCAN_RESULTS_AVAILABLE_ACTION");
    expect(source).toContain("startScan()");
    expect(source).toContain("RECEIVER_NOT_EXPORTED");
  });
  it("does not run scanning from a background service", () => {
    expect(source).not.toMatch(/startForegroundService|AttendanceHeartbeatService/);
    expect(source).toContain("SCAN_TIMEOUT_MS = 8_000L");
  });
});
