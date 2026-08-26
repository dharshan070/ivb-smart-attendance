import type { Metadata } from "next";

import { DeviceRequestsBoard } from "@/app/admin/devices/DeviceRequestsBoard";
import { CAPABILITIES } from "@/lib/auth/capabilities";
import { requireCapabilityPage } from "@/lib/auth/context";
import { serviceClient } from "@/lib/supabase/service";
import { rpc } from "@/lib/supabase/rpc";

export const metadata: Metadata = { title: "Device changes · IVB Smart Attendance" };
export const dynamic = "force-dynamic";

/**
 * Gated on APPROVE_DEVICE_REBIND rather than on being an admin, so this is one of the
 * screens an administrator can hand to the person who actually staffs the department
 * office. The check is re-resolved on every request, and again inside the SQL function.
 */
export default async function DeviceRequestsPage() {
  const staff = await requireCapabilityPage(CAPABILITIES.APPROVE_DEVICE_REBIND);

  const result = await rpc(serviceClient(), "ivb_list_rebind_requests", {
    p_actor_id: staff.facultyId,
    p_include_decided: false,
  });

  return (
    <>
      <header className="flex flex-col gap-xs">
        <h1 className="text-headline-lg font-geist text-on-surface">Device changes</h1>
        <p className="max-w-2xl text-body-md text-on-surface-variant">
          One account stays on one device, so a student cannot sign in as a classmate. When
          someone gets a new phone — or clears their browser data, which is enough on its own
          — they end up here.
        </p>
      </header>

      <DeviceRequestsBoard initialRequests={result.requests ?? []} />
    </>
  );
}
