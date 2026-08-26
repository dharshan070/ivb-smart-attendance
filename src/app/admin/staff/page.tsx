import type { Metadata } from "next";

import { requireAdminPage } from "@/lib/auth/context";
import { serviceClient } from "@/lib/supabase/service";
import { rpc } from "@/lib/supabase/rpc";
import { StaffBoard } from "@/app/admin/staff/StaffBoard";

export const metadata: Metadata = { title: "Staff · IVB Smart Attendance" };
export const dynamic = "force-dynamic";

/**
 * Staff accounts — base-role admin only.
 *
 * MANAGE_FACULTY is non-grantable for the reason this screen makes obvious: everything on
 * it can be used to manufacture another administrator.
 */
export default async function StaffPage() {
  const admin = await requireAdminPage();

  const result = await rpc(serviceClient(), "ivb_list_staff", { p_actor_id: admin.facultyId });

  return (
    <>
      <header className="flex flex-col gap-xs">
        <h1 className="text-headline-lg font-geist text-on-surface">Staff</h1>
        <p className="max-w-2xl text-body-md text-on-surface-variant">
          Accounts, roles and credential resets. The system refuses to let you demote or
          deactivate the last active administrator, or to remove your own — there is no way back
          in afterwards if it did.
        </p>
      </header>

      <StaffBoard initial={result.staff ?? []} activeAdmins={result.active_admins ?? 0} />
    </>
  );
}
