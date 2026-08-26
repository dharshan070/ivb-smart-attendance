"use client";

import { useState } from "react";

import { Card, CardBody, CardHeader, FormError, Icon, NotEnabledControl, StatLabel, cx } from "@/components/ui";
import {
  POLICY_CHOICES,
  SETTING_KEYS,
  SETTING_PRESENTATION,
  isReloginPolicy,
  type ReloginPolicy,
} from "@/lib/auth/settings";
import type { AppSetting } from "@/lib/supabase/rpc";
import { formatTimestamp } from "@/lib/time";

/**
 * Operational switches.
 *
 * The re-login policy is live and drives ivb_check_student_device on the very next sign-in —
 * no deploy, no restart. The mobile-only row is in the database but nothing reads it, so it
 * renders as a disabled control that says exactly that rather than as a toggle which would
 * appear to do something and do nothing.
 */
export function SettingsBoard({ initialSettings }: { initialSettings: AppSetting[] }) {
  const [settings, setSettings] = useState(initialSettings);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  const policy = settings.find((setting) => setting.key === SETTING_KEYS.STUDENT_RELOGIN_POLICY);
  const mobileOnly = settings.find((setting) => setting.key === SETTING_KEYS.STUDENT_MOBILE_ONLY);
  const current = isReloginPolicy(policy?.value) ? policy.value : "DEVICE_CHANGE_ONLY";

  async function choose(next: ReloginPolicy) {
    if (next === current) return;

    setBusy(next);
    setError(null);
    setSaved(null);

    try {
      const response = await fetch("/api/admin/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: SETTING_KEYS.STUDENT_RELOGIN_POLICY, value: next }),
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
      setSaved("Saved. It applies to the next sign-in — nobody has to be signed out.");
    } catch {
      setError("Could not reach the server.");
    } finally {
      setBusy(null);
    }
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
          <NotEnabledControl
            label="Phone only"
            reason={SETTING_PRESENTATION[SETTING_KEYS.STUDENT_MOBILE_ONLY].notEnabledReason ?? ""}
          />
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
