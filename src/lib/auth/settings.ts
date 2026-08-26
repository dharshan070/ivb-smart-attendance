/**
 * The operational switches an administrator can change without a deploy.
 *
 * Client-safe: the settings screen renders from this. The database is still the authority —
 * `ivb_set_setting` re-checks that the caller is an administrator and re-validates the
 * policy value, whatever this file says.
 *
 * WHY THERE IS AN "IMPLEMENTED" FLAG. `app_settings` holds a row that nothing reads yet.
 * Rendering it as a working toggle would be a fake feature in the exact sense rule 9
 * forbids: it would look like it did something, and flipping it would change nothing about
 * who can sign in. So a setting whose enforcement does not exist renders as a disabled
 * control that says so, and the API refuses to write it. Flip this to `true` in the same
 * change that makes something actually read the value — not before.
 */

export const SETTING_KEYS = {
  STUDENT_RELOGIN_POLICY: "student_relogin_policy",
  STUDENT_MOBILE_ONLY: "student_mobile_only",
} as const;

export type SettingKey = (typeof SETTING_KEYS)[keyof typeof SETTING_KEYS];

export const RELOGIN_POLICIES = ["DEVICE_CHANGE_ONLY", "ONCE_PER_DAY", "ANY_RELOGIN"] as const;
export type ReloginPolicy = (typeof RELOGIN_POLICIES)[number];

export function isReloginPolicy(value: unknown): value is ReloginPolicy {
  return typeof value === "string" && (RELOGIN_POLICIES as readonly string[]).includes(value);
}

export interface PolicyChoice {
  value: ReloginPolicy;
  label: string;
  detail: string;
  /** The cost of choosing it, in the words of the person who will pay it. */
  consequence: string;
}

/**
 * The three re-login policies.
 *
 * Stricter is NOT safer here, and the copy says so. What shows an account is not being lent
 * out is the DEVICE, which `DEVICE_CHANGE_ONLY` already pins. The stricter options add
 * queue work for staff every time a battery dies or a cookie is cleared, and buy nothing —
 * the same phone is still the same phone.
 */
export const POLICY_CHOICES: readonly PolicyChoice[] = [
  {
    value: "DEVICE_CHANGE_ONLY",
    label: "Only a new device",
    detail:
      "Signing out and back in on the same phone is free. Staff are asked only when the device itself changes.",
    consequence: "Recommended. Staff see a request when someone genuinely changes phone.",
  },
  {
    value: "ONCE_PER_DAY",
    label: "Once a day, after signing out",
    detail:
      "After a deliberate sign-out, signing back in that day needs staff approval. A session that simply expired costs nothing.",
    consequence: "A student who signs out at lunch has to find a staff member to get back in.",
  },
  {
    value: "ANY_RELOGIN",
    label: "Every sign-in after the first",
    detail: "Every sign-in beyond the first needs staff approval, on any device.",
    consequence:
      "A flat battery becomes a queue. Expect a request from most of the room, most days.",
  },
];

export interface SettingPresentation {
  key: SettingKey;
  /** False renders a disabled control instead of a working one, and the API refuses writes. */
  implemented: boolean;
  /** Required when not implemented, so nobody ships a mystery greyed-out row. */
  notEnabledReason?: string;
}

export const SETTING_PRESENTATION: Record<SettingKey, SettingPresentation> = {
  [SETTING_KEYS.STUDENT_RELOGIN_POLICY]: {
    key: SETTING_KEYS.STUDENT_RELOGIN_POLICY,
    implemented: true,
  },
  [SETTING_KEYS.STUDENT_MOBILE_ONLY]: {
    key: SETTING_KEYS.STUDENT_MOBILE_ONLY,
    implemented: false,
    notEnabledReason:
      "Nothing reads this yet, so switching it on would refuse nobody. It is left visible rather than hidden because the row is really in the database and will start working when the check is built.",
  },
};

/** A key this application knows about at all — implemented or not. */
export function isKnownSetting(key: string): key is SettingKey {
  return Object.prototype.hasOwnProperty.call(SETTING_PRESENTATION, key);
}

/**
 * The keys an administrator may actually write today.
 *
 * Deliberately narrower than isKnownSetting: a key can exist in app_settings, be listed on
 * the screen, and still be unwritable because nothing enforces it. The two answers are
 * different and the caller is told which is which — "there is no such setting" and "that
 * one does not do anything yet" send an administrator to different places.
 */
export function isWritableSetting(key: string): key is SettingKey {
  return isKnownSetting(key) && SETTING_PRESENTATION[key].implemented;
}
