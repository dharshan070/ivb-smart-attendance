import { describe, expect, it } from "vitest";

import {
  SETTING_KEYS,
  SETTING_PRESENTATION,
  isKnownSetting,
  isWritableSetting,
  type SettingKey,
} from "@/lib/auth/settings";

/**
 * Rule 9, kept alive after the last unimplemented setting was implemented.
 *
 * This used to be an end-to-end check: PATCH student_mobile_only and watch it be refused
 * with NOT_ENABLED. That check is gone, because the setting is now enforced and the e2e
 * would have been asserting a lie. The RULE it was protecting has not gone anywhere —
 * the next switch somebody adds will sit in app_settings before anything reads it, and it
 * must not be writable in the meantime.
 *
 * So the rule is pinned here, over whatever the presentation map happens to contain, and
 * it keeps working the moment a not-yet-enforced key appears.
 */

const ALL_KEYS = Object.values(SETTING_KEYS) as SettingKey[];

describe("which settings an administrator may write", () => {
  it("knows every key it advertises, and nothing else", () => {
    for (const key of ALL_KEYS) {
      expect(isKnownSetting(key), key).toBe(true);
    }

    for (const junk of ["", "no_such_setting", "student_relogin", "__proto__", "constructor"]) {
      expect(isKnownSetting(junk), junk).toBe(false);
    }
  });

  it("ties writability to enforcement, key by key", () => {
    // The invariant, not today's answer: a key is writable exactly when something reads it.
    for (const key of ALL_KEYS) {
      expect(isWritableSetting(key), key).toBe(SETTING_PRESENTATION[key].implemented);
    }
  });

  it("never lets an unenforced key be written", () => {
    const unenforced = ALL_KEYS.filter((key) => !SETTING_PRESENTATION[key].implemented);

    for (const key of unenforced) {
      expect(isWritableSetting(key), key).toBe(false);
    }

    // Today there are none, and that is worth stating rather than hiding behind a loop
    // over an empty array — if this number changes, the two assertions above start biting.
    expect(unenforced).toEqual([]);
  });

  it("makes an unenforced key explain itself", () => {
    // Nobody ships a mystery greyed-out row. The reason is what the screen renders.
    for (const key of ALL_KEYS) {
      const presentation = SETTING_PRESENTATION[key];
      if (!presentation.implemented) {
        expect(presentation.notEnabledReason, key).toBeTruthy();
        expect((presentation.notEnabledReason ?? "").length, key).toBeGreaterThan(20);
      }
    }
  });

  it("describes every key it declares", () => {
    // A key in SETTING_KEYS with no presentation entry would be invisible to the screen and
    // unwritable through the API, with nothing saying why.
    for (const key of ALL_KEYS) {
      expect(SETTING_PRESENTATION[key], key).toBeDefined();
      expect(SETTING_PRESENTATION[key].key, key).toBe(key);
    }
  });

  it("refuses a key that only LOOKS like one of ours", () => {
    // isKnownSetting is a lookup on an object. Prototype keys must not answer it.
    expect(isWritableSetting("toString")).toBe(false);
    expect(isWritableSetting("hasOwnProperty")).toBe(false);
  });
});
