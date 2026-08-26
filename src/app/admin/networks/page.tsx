import type { Metadata } from "next";

import { requireCapabilityPage } from "@/lib/auth/context";
import { CAPABILITIES } from "@/lib/auth/capabilities";
import { serviceClient } from "@/lib/supabase/service";
import { rpc } from "@/lib/supabase/rpc";
import { NetworksBoard } from "@/app/admin/networks/NetworksBoard";

export const metadata: Metadata = { title: "Campus network · IVB Smart Attendance" };
export const dynamic = "force-dynamic";

export default async function NetworksPage() {
  // Gated on the capability, not on being an admin — this is one of the screens an admin
  // can hand to a teacher, and the check is re-resolved on every request.
  const staff = await requireCapabilityPage(CAPABILITIES.MANAGE_NETWORKS);

  const result = await rpc(serviceClient(), "ivb_list_networks", { p_actor_id: staff.facultyId });

  return (
    <>
      <header className="flex flex-col gap-xs">
        <h1 className="text-headline-lg font-geist text-on-surface">Campus network</h1>
        <p className="max-w-2xl text-body-md text-on-surface-variant">
          The address ranges a request must come from when a lecture requires network verification.
        </p>
      </header>

      <NetworksBoard
        initialNetworks={result.networks ?? []}
        lecturesRequiring={result.lectures_requiring ?? 0}
      />
    </>
  );
}
