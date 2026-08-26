import type { Metadata } from "next";

import { requireCapabilityPage } from "@/lib/auth/context";
import { CAPABILITIES } from "@/lib/auth/capabilities";
import { serviceClient } from "@/lib/supabase/service";
import { rpc } from "@/lib/supabase/rpc";
import { StudentsBoard } from "@/app/admin/students/StudentsBoard";

export const metadata: Metadata = { title: "Students · IVB Smart Attendance" };
export const dynamic = "force-dynamic";

export default async function StudentsPage() {
  const staff = await requireCapabilityPage(CAPABILITIES.MANAGE_STUDENTS);

  const result = await rpc(serviceClient(), "ivb_list_students", {
    p_actor_id: staff.facultyId,
    p_search: null,
    p_limit: 100,
    p_offset: 0,
  });

  return (
    <>
      <header className="flex flex-col gap-xs">
        <h1 className="text-headline-lg font-geist text-on-surface">Students</h1>
        <p className="max-w-2xl text-body-md text-on-surface-variant">
          Roll numbers, classes and PINs. Resetting a PIN is a separate permission from editing
          a record, because it is the one that lets somebody sign in as that student.
        </p>
      </header>

      <StudentsBoard
        initial={result.students ?? []}
        // Held right now, on this request. A revoked permission disables the button on the
        // next page load, and the endpoint refuses it regardless.
        mayResetPin={result.may_reset_pin ?? false}
      />
    </>
  );
}
