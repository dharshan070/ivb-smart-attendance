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
