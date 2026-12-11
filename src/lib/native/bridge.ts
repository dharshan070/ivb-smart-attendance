/**
 * The web half of the native bridge.
 *
 * Every function here is a NO-OP in a browser. Not "throws", not "logs a warning" — it
 * returns and nothing happens. That is what keeps the promise that the website is unchanged:
 * the only code paths that behave differently are the ones running inside the Android shell,
 * and a browser never reaches them.
 *
 * `@capacitor/core` is imported dynamically, inside the functions, for two reasons. It keeps
 * the module out of the server render entirely (it touches browser globals), and it keeps it
 * out of the initial client bundle for the overwhelming majority of users, who are on the web.
 */

/** The shape the Kotlin plugin exposes. Three methods; none of them carries a secret. */
interface AttendanceBridge {
  start(options: { lectureId: string }): Promise<{ started: boolean }>;
  stop(): Promise<{ stopped: boolean }>;
  getDeviceId(): Promise<{ deviceId: string }>;
}

export interface WifiScanResult {
  status: "fresh" | "throttled_or_stale" | "throttled_or_unavailable" | "timeout_cached" | "permission_denied" | "wifi_unavailable" | "wifi_disabled" | "location_services_disabled" | "scan_unavailable";
  results_updated: boolean;
  captured_at: number;
  scan_freshness_ms: number | null;
  connected_ssid: string | null;
  connected_bssid: string | null;
  wifi_connection_status: "connected" | "disconnected" | "unknown";
  measurements: Array<{ bssid: string; signal_dbm: number; frequency_mhz: number; frequency_band: "2.4GHz" | "5GHz" | "6GHz" | "unknown"; age_ms: number }>;
}

interface WifiScannerBridge { scan(): Promise<WifiScanResult> }

/**
 * Resolved once and cached — including the `null` answer, so a browser pays for the import
 * check exactly once and never again.
 */
let cached: Promise<AttendanceBridge | null> | null = null;
let wifiScanner: Promise<WifiScannerBridge | null> | null = null;

function resolvePlugin(): Promise<AttendanceBridge | null> {
  if (cached) return cached;

  cached = (async () => {
    if (typeof window === "undefined") return null;

    // THE GATE IS THE INJECTED GLOBAL, NOT THE IMPORT.
    //
    // The Android shell injects `window.Capacitor` into the WebView before any of our code
    // runs, so its absence is a complete and instant answer for a browser. Checking it first
    // means a web visitor never downloads @capacitor/core at all — the dynamic import below
    // is only ever reached inside the shell. Importing first and asking afterwards would have
    // cost every student on the website an 8 KB request to be told "you are on the web".
    const injected = (window as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
    if (typeof injected?.isNativePlatform !== "function" || !injected.isNativePlatform()) {
      return null;
    }

    try {
      const { registerPlugin } = await import("@capacitor/core");
      return registerPlugin<AttendanceBridge>("Attendance");
    } catch {
      // A shell too old to carry the plugin, or a broken runtime. Behaving exactly like the
      // web is the right answer: the browser heartbeat and the wake lock still work.
      return null;
    }
  })();

  return cached;
}

function resolveWifiScanner(): Promise<WifiScannerBridge | null> {
  if (wifiScanner) return wifiScanner;
  wifiScanner = (async () => {
    if (typeof window === "undefined") return null;
    const injected = (window as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
    if (typeof injected?.isNativePlatform !== "function" || !injected.isNativePlatform()) return null;
    try {
      const { registerPlugin } = await import("@capacitor/core");
      return registerPlugin<WifiScannerBridge>("WifiScanner");
    } catch { return null; }
  })();
  return wifiScanner;
}

/** Explicit user-initiated scan; browser clients use the manual-entry fallback. */
export async function nativeWifiScan(): Promise<WifiScanResult | null> {
  const plugin = await resolveWifiScanner();
  if (!plugin) return null;
  return plugin.scan();
}

/** Is this the Android shell rather than a browser? */
export async function isNativeShell(): Promise<boolean> {
  return (await resolvePlugin()) !== null;
}

/**
 * Ask the native service to take over the heartbeat.
 *
 * MUST only be called after the server has accepted a punch-in. This does not make a student
 * present and cannot: it starts a process whose every beat is judged by the same server, the
 * same chain and the same rules as a beat from the browser.
 *
 * Failure is deliberately silent. If the service cannot start, the student keeps the browser
 * heartbeat and the wake lock they would have had anyway — strictly no worse than the web,
 * which is the floor this whole feature must never fall below.
 */
export async function startNativeHeartbeat(lectureId: string): Promise<void> {
  const plugin = await resolvePlugin();
  if (!plugin) return;

  try {
    await plugin.start({ lectureId });
  } catch {
    /* see above */
  }
}

/** Stop it. Safe to call when nothing is running, and safe to call on the web. */
export async function stopNativeHeartbeat(): Promise<void> {
  const plugin = await resolvePlugin();
  if (!plugin) return;

  try {
    await plugin.stop();
  } catch {
    /* see above */
  }
}

/**
 * This device's id for the existing binding check, or null in a browser.
 *
 * The caller falls back to `browserDeviceId()` — see resolveDeviceId in
 * `@/lib/auth/device-id`, which is the only place these two sources are chosen between.
 */
export async function nativeDeviceId(): Promise<string | null> {
  const plugin = await resolvePlugin();
  if (!plugin) return null;

  try {
    const { deviceId } = await plugin.getDeviceId();
    return deviceId?.trim() || null;
  } catch {
    return null;
  }
}

/** Test seam. Resets the cached lookup so a suite can exercise both platforms. */
export function __resetBridgeForTests(): void {
  cached = null;
  wifiScanner = null;
}
