import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { requireStaffPage } from "@/lib/auth/context";
import { serviceClient } from "@/lib/supabase/service";
import { rpc } from "@/lib/supabase/rpc";
import { LectureConsole } from "@/app/faculty/lectures/[id]/LectureConsole";

export const metadata: Metadata = { title: "Lecture · IVB Smart Attendance" };
export const dynamic = "force-dynamic";

/**
 * The lecture console.
 *
 * ivb_lecture_register() decides whether this staff member may see this lecture at all,
 * and it decides BEFORE any data is assembled. A teacher asking for a colleague's lecture
 * gets a 404 with nothing in the response body — not a page with the rows filtered out.
 */
export default async function LecturePage({ params }: PageProps<"/faculty/lectures/[id]">) {
  const staff = await requireStaffPage();
  const { id } = await params;

  const register = await rpc(serviceClient(), "ivb_lecture_register", {
    p_actor_id: staff.facultyId,
    p_lecture_id: id,
  });

  // FORBIDDEN and NO_SUCH_LECTURE both render as "not found", so the page cannot be used to
  // discover which lecture ids exist.
  if (!register.ok || !register.lecture) notFound();

  return <LectureConsole initial={register} />;
}
