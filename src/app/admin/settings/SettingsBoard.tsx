"use client";

import { useState } from "react";

import { Card, CardBody, CardHeader, FormError, Icon, StatLabel, cx } from "@/components/ui";
import {
  POLICY_CHOICES,
  SETTING_KEYS,
  isReloginPolicy,
  type ReloginPolicy,
} from "@/lib/auth/settings";
import type { AppSetting } from "@/lib/supabase/rpc";
import { formatTimestamp } from "@/lib/time";

/**
 * Operational switches.
 *
 * Both switches are live and take effect on the very next sign-in — no deploy, no restart,
 * and nobody is signed out. The re-login policy drives ivb_check_student_device; the
 * phone-only switch is read by the sign-in routes.
 *
 * Neither is presented as more than it is. Stricter re-login policies buy queue work rather
 * than security, and the phone check reads a string the browser chooses to send — the copy
 * on both says so, because an administrator turning one on should know what they are
 * getting.
 */
export function SettingsBoard({ initialSettings }: { initialSettings: AppSetting[] }) {
  const [settings, setSettings] = useState(initialSettings);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  const policy = settings.find((setting) => setting.key === SETTING_KEYS.STUDENT_RELOGIN_POLICY);
  const mobileOnly = settings.find((setting) => setting.key === SETTING_KEYS.STUDENT_MOBILE_ONLY);
  const current = isReloginPolicy(policy?.value) ? policy.value : "DEVICE_CHANGE_ONLY";

  const mobileOnlyOn = mobileOnly?.value === true;

  async function save(key: string, value: unknown, busyKey: string, note: string) {
    setBusy(busyKey);
    setError(null);
    setSaved(null);

    try {
      const response = await fetch("/api/admin/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key, value }),
      });
      const body = (await response.json()) as { message?: string };

      if (!response.ok) {
        setError(body.message ?? "That change was refused.");
        return;
      }

      // Re-read rather than patch state locally: the row carries who changed it and when,
      // and those come from the database, not from this component's guess.
      const refreshed = await fetch("/api/admin/settings");
      if (refreshed.ok) {
        const payload = (await refreshed.json()) as { settings?: AppSetting[] };
        setSettings(payload.settings ?? []);
      }
      setSaved(note);
    } catch {
      setError("Could not reach the server.");
    } finally {
      setBusy(null);
    }
  }

  function choose(next: ReloginPolicy) {
    if (next === current) return;
    void save(
      SETTING_KEYS.STUDENT_RELOGIN_POLICY,
      next,
      next,
      "Saved. It applies to the next sign-in — nobody has to be signed out.",
    );
  }

  function togglePhoneOnly() {
    void save(
      SETTING_KEYS.STUDENT_MOBILE_ONLY,
      !mobileOnlyOn,
      SETTING_KEYS.STUDENT_MOBILE_ONLY,
      mobileOnlyOn
        ? "Saved. Students can sign in from any device again."
        : "Saved. From the next sign-in, students on a desktop are turned away.",
    );
  }

  return (
    <div className="flex flex-col gap-lg">
      <FormError>{error}</FormError>

      {saved && (
        <p className="flex items-start gap-sm rounded-card border border-hairline bg-surface-raised px-md py-sm text-body-md text-on-surface">
          <Icon name="check_circle" size={18} className="mt-0.5 text-status-present" />
          {saved}
        </p>
      )}

      {/* ---- The live one ------------------------------------------------ */}
      <Card>
        <CardHeader>
          <div className="flex flex-col gap-xs">
            <span className="text-body-lg text-on-surface">
              {policy?.label ?? "When a student needs staff approval to sign in"}
            </span>
            <span className="text-body-md text-on-surface-variant">
              Every option here still binds one account to one device. What changes is how
              often a student has to ask a member of staff to let them back in.
            </span>
          </div>
        </CardHeader>

        <CardBody className="flex flex-col gap-sm">
          {POLICY_CHOICES.map((choice) => {
            const active = choice.value === current;
            return (
              <button
                key={choice.value}
                type="button"
                onClick={() => choose(choice.value)}
                disabled={busy !== null}
                aria-pressed={active}
                className={cx(
                  "flex w-full items-start gap-sm rounded-control border px-md py-sm text-left transition-colors",
                  active
                    ? "border-primary bg-primary/10"
                    : "border-hairline hover:bg-surface-raised disabled:hover:bg-transparent",
                  busy !== null && "opacity-60",
                )}
              >
                <Icon
                  name={active ? "radio_button_checked" : "radio_button_unchecked"}
                  size={20}
                  className={cx("mt-0.5 shrink-0", active ? "text-primary" : "text-outline")}
                />
                <span className="flex flex-col gap-xs">
                  <span className="text-body-lg text-on-surface">
                    {choice.label}
                    {busy === choice.value && " …"}
                  </span>
                  <span className="text-body-md text-on-surface-variant">{choice.detail}</span>
                  <span
                    className={cx(
                      "text-body-md",
                      choice.value === "DEVICE_CHANGE_ONLY"
                        ? "text-status-present"
                        : "text-status-paused",
                    )}
                  >
                    {choice.consequence}
                  </span>
                </span>
              </button>
            );
          })}

          <p className="flex items-start gap-sm text-body-md text-on-surface-variant">
            <Icon name="info" size={16} className="mt-0.5 shrink-0" />
            <span>
              Stricter is not safer. What shows an account is not being lent out is the
              device, which every option above already pins — the stricter two mostly add
              queue work for whoever staffs the office.
            </span>
          </p>

          <LastChanged setting={policy} />
        </CardBody>
      </Card>

      {/* ---- The one that is not wired up yet ----------------------------- */}
      <Card>
        <CardHeader>
          <div className="flex flex-col gap-xs">
            <span className="text-body-lg text-on-surface">
              {mobileOnly?.label ?? "Students may only sign in from a phone"}
            </span>
            <span className="text-body-md text-on-surface-variant">
              {mobileOnly?.description}
            </span>
          </div>
        </CardHeader>

        <CardBody className="flex flex-col gap-sm">
          <button
            type="button"
            onClick={togglePhoneOnly}
            disabled={busy !== null}
            aria-pressed={mobileOnlyOn}
            className={cx(
              "flex w-full items-center justify-between gap-md rounded-control border px-md py-sm text-left transition-colors",
              mobileOnlyOn ? "border-primary bg-primary/10" : "border-hairline hover:bg-surface-raised",
              busy !== null && "opacity-60",
            )}
          >
            <span className="flex flex-col gap-xs">
              <span className="text-body-lg text-on-surface">
                {mobileOnlyOn ? "On — phones only" : "Off — any device"}
                {busy === SETTING_KEYS.STUDENT_MOBILE_ONLY && " …"}
              </span>
              <span className="text-body-md text-on-surface-variant">
                {mobileOnlyOn
                  ? "A student signing in from a desktop is turned away and told to use their phone."
                  : "Students can sign in from whatever they are holding."}
              </span>
            </span>
            <Icon
              name={mobileOnlyOn ? "toggle_on" : "toggle_off"}
              size={32}
              className={mobileOnlyOn ? "shrink-0 text-primary" : "shrink-0 text-outline"}
            />
          </button>

          <p className="flex items-start gap-sm text-body-md text-status-paused">
            <Icon name="warning" size={16} className="mt-0.5 shrink-0" />
            <span>
              This reads the User-Agent, which any browser can change in two clicks of its
              developer tools. It stops a class opening the site on the lab desktops; it does
              not stop a student who wants to get past it. It also catches iPads, which
              report themselves as Macs.
            </span>
          </p>

          <LastChanged setting={mobileOnly} />
        </CardBody>
      </Card>
    </div>
  );
}

function LastChanged({ setting }: { setting: AppSetting | undefined }) {
  if (!setting) return null;

  return (
    <div className="flex flex-col gap-xs border-t border-hairline pt-sm">
      <StatLabel>Last changed</StatLabel>
      <span className="text-body-md text-on-surface-variant">
        {formatTimestamp(setting.updated_at)}
        {setting.updated_by ? ` · ${setting.updated_by}` : " · never changed from the default"}
      </span>
    </div>
  );
}
