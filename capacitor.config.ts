import type { CapacitorConfig } from "@capacitor/cli";

/**
 * The native shell.
 *
 * IVB is a SERVER-RENDERED Next.js app — 35 API routes, a proxy that resolves the session
 * against the database on every request, and an opaque httpOnly session cookie. It cannot be
 * statically exported, so the usual Capacitor pattern of bundling a web build into the app
 * does not apply here.
 *
 * Instead the shell POINTS AT the deployed origin. The web application ships exactly as it
 * does today: nothing is copied, nothing is rewritten, and deleting this file would leave
 * the website untouched. What the shell adds is a process that can keep running when the
 * screen locks — see AttendanceHeartbeatService.kt.
 *
 * WHY webDir STILL EXISTS: Capacitor requires one, and with a remote server.url its contents
 * are only reached when the origin cannot be. `native/webdir/index.html` is therefore an
 * honest offline notice, not a copy of the app.
 */

/**
 * Which origin the shell loads.
 *
 * Defaults to production. Override for real-device testing against a dev server on the LAN:
 *
 *   IVB_APP_URL=http://192.168.1.5:3000 npx cap sync android
 *
 * `next dev` already binds 0.0.0.0, so a phone on the same Wi-Fi can reach it. Note that a
 * plaintext http:// origin ALSO requires flipping `cleartext` below and the manifest's
 * usesCleartextTraffic — deliberately awkward, because a release build must never ship it.
 */
const APP_URL = process.env.IVB_APP_URL ?? "https://ivb-smart-attendance.vercel.app";

const isCleartext = APP_URL.startsWith("http://");

if (isCleartext && process.env.NODE_ENV === "production") {
  throw new Error(
    "Refusing to build a release shell against a plaintext origin. Set IVB_APP_URL to an https:// URL.",
  );
}

const config: CapacitorConfig = {
  appId: "edu.ivb.attendance",
  appName: "IVB Attendance",
  webDir: "native/webdir",

  server: {
    url: APP_URL,
    // The session cookie is issued Secure in production; the WebView must speak https for
    // it to be sent at all.
    androidScheme: "https",
    cleartext: isCleartext,
  },

  android: {
    /**
     * Chrome DevTools (`chrome://inspect`) attaches to the WebView only when this is on, and
     * the real-device test procedure needs it — capturing a heartbeat to replay is how the
     * "an old beat cannot manufacture duration" scenario is checked.
     *
     * Tied to the origin rather than to the build type, so it can only ever be on while the
     * shell is pointed at a plaintext test server. A build aimed at production is aimed at
     * students' phones, and an inspectable WebView there would expose a live session to
     * anyone who plugged the handset into a laptop.
     */
    webContentsDebuggingEnabled: isCleartext,
  },
};

export default config;
