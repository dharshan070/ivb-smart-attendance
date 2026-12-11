import type { Metadata } from "next";

import { requireStaffPage } from "@/lib/auth/context";
import { serviceClient } from "@/lib/supabase/service";
import { isFaceEnabled } from "@/lib/verification/face/provider";
import { NewLectureForm } from "@/app/faculty/lectures/new/NewLectureForm";

export const metadata: Metadata = { title: "New lecture · IVB Smart Attendance" };
export const dynamic = "force-dynamic";

export default async function NewLecturePage() {
  await requireStaffPage();

  // Whether requiring the college network is even offerable. Reading the count rather than
  // the rows: this page has no business seeing the college's address ranges.
  const { count } = await serviceClient()
    .from("allowed_networks")
    .select("id", { count: "exact", head: true })
    .eq("is_active", true);

  const networkFlagReady = process.env.IVB_NETWORK_ATTENDANCE_ENABLED === "true" && process.env.IVB_PRESENCE_INGEST_ENABLED === "true";
  let networkZones: Array<{ id: string; name: string }> = [];
  if (networkFlagReady) {
    const client = serviceClient();
    const [zones, accessPoints, controllers] = await Promise.all([
      client.from("campus_zones").select("id,name").eq("attendance_eligible", true),
      client.from("presence_access_points").select("zone_id,controller_id").eq("enabled", true).not("zone_id", "is", null),
      client.from("presence_controllers").select("id").eq("enabled", true),
    ]);
    if (!zones.error && !accessPoints.error && !controllers.error) {
      const enabledControllers = new Set((controllers.data ?? []).map((controller) => controller.id));
      const mappedZones = new Set((accessPoints.data ?? []).filter((point) => point.controller_id && enabledControllers.has(point.controller_id)).map((point) => point.zone_id).filter((id): id is string => id !== null));
      networkZones = (zones.data ?? []).filter((zone) => mappedZones.has(zone.id));
    }
  }

  return (
    <>
      <header className="flex flex-col gap-xs">
        <h1 className="text-headline-lg font-geist text-on-surface">New guest lecture</h1>
        <p className="max-w-2xl text-body-md text-on-surface-variant">
          Set the window, the lunch break and the threshold. The countable total and the time each
          student must earn are derived from those — you never enter them.
        </p>
      </header>

      {/* Whether a face provider is connected at all. Offering the switch without one
          would let a lecture require a check nothing can satisfy, which fails closed and
          stops every student earning time. */}
      <NewLectureForm campusNetworkReady={(count ?? 0) > 0} faceReady={isFaceEnabled()} networkZones={networkZones} />
    </>
  );
}
