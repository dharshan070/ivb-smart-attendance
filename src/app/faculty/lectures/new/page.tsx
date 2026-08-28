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
      <NewLectureForm campusNetworkReady={(count ?? 0) > 0} faceReady={isFaceEnabled()} />
    </>
  );
}
