import { nativeDeviceId } from "@/lib/native/bridge";

/**
 * The browser half of device binding.
 *
 * A random id, generated once and kept in localStorage. It is not a secret and proves
 * nothing on its own — the server peppers it into a fingerprint and compares that against
 * the one device the student is bound to. Sending a made-up id does not get anybody in;
 * it produces a fingerprint that matches nothing, which is a refusal.
 *
 * Deliberately NOT a cookie: cookie-clearing is routine and would unbind students who did
 * nothing wrong, and an httpOnly cookie the server sets would be re-issued to whoever asks.
 */

export const DEVICE_ID_STORAGE_KEY = "ivb_device_id";

/**
 * The id for this browser, creating one on first use.
 *
 * Returns null when storage is unavailable — private browsing, or a browser configured to
 * refuse site data. The caller sends null and the server answers with a refusal that says
 * what to change. Never invent a fallback id here: a value that changes on every request
 * would ask staff to approve a new device every single time.
 */
export function browserDeviceId(): string | null {
  try {
    const existing = window.localStorage.getItem(DEVICE_ID_STORAGE_KEY);
    if (existing) return existing;

    const fresh = window.crypto.randomUUID();
    window.localStorage.setItem(DEVICE_ID_STORAGE_KEY, fresh);
    return fresh;
  } catch {
    return null;
  }
}

/**
 * The id to send at sign-in — native store first, localStorage otherwise.
 *
 * WHAT THIS CHANGES ON THE SERVER: nothing. `deviceFingerprint()` still peppers and hashes
 * whatever string arrives, `ivb_check_student_device` still compares it against the one
 * device the student is bound to, and an unrecognised id is still refused and still sent to
 * staff. This function only decides WHERE the client's own id is kept.
 *
 * WHY THE NATIVE STORE IS PREFERRED WHEN IT EXISTS: it is strictly more durable. localStorage
 * is cleared by "clear browsing data", which unbinds students who did nothing wrong and buries
 * the staff queue in work that means nothing. App-private storage is not swept by that, and it
 * is not reachable by other apps.
 *
 * WHAT IT IS NOT: a way in. The id is not a secret and proves nothing on its own — it still
 * has to arrive with a correct PIN, and it still has to be the id staff approved. Substituting
 * a made-up one produces a fingerprint that matches nothing, which is a refusal.
 *
 * THE ONE OPERATIONAL CONSEQUENCE, stated plainly: the app and the browser are separate
 * stores, so a student's first sign-in inside the app presents an id the server has never
 * seen and raises one device-approval request. That is the binding rule working, not failing.
 */
export async function resolveDeviceId(): Promise<string | null> {
  const native = await nativeDeviceId();
  if (native) return native;

  return browserDeviceId();
}
