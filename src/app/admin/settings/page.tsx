import type { Metadata } from "next";

import { SettingsBoard } from "@/app/admin/settings/SettingsBoard";
import { requireAdminPage } from "@/lib/auth/context";
import { serviceClient } from "@/lib/supabase/service";
import { rpc } from "@/lib/supabase/rpc";

export const metadata: Metadata = { title: "Settings · IVB Smart Attendance" };
export const dynamic = "force-dynamic";

/**
 * Administrator only — and deliberately NOT a delegable capability.
 *
 * The device queue is the screen an admin hands to the department office. This is the one
 * that decides how much work that queue gets, for every student at once, so it stays with
 * the base role. `ivb_list_settings` checks the same thing independently.
 */
export default async function SettingsPage() {
  const admin = await requireAdminPage();

  const result = await rpc(serviceClient(), "ivb_list_settings", { p_actor_id: admin.facultyId });

  return (
    <>
      <header className="flex flex-col gap-xs">
        <h1 className="text-headline-lg font-geist text-on-surface">Settings</h1>
        <p className="max-w-2xl text-body-md text-on-surface-variant">
          Switches you can change without a deploy. Each one takes effect on the next
          sign-in, and each change is written to the audit log — a rule that quietly loosened
          is indistinguishable from a bug when someone later asks why attendance looks wrong.
        </p>
      </header>

      <SettingsBoard initialSettings={result.settings ?? []} />
    </>
  );
}
