import { requireStudentPage } from "@/lib/auth/context";
import { StudentBottomNav, StudentTopBar } from "@/components/nav/StudentNav";
import { serviceClient } from "@/lib/supabase/service";

export const dynamic = "force-dynamic";

/**
 * The guard runs BEFORE any child renders.
 *
 * A non-student who asks for /student is redirected during server rendering, so the
 * browser never receives this markup and never receives the data inside it. There is no
 * flash of a dashboard to hide afterwards, because none was ever sent.
 */
export default async function StudentLayout({ children }: LayoutProps<"/student">) {
  const student = await requireStudentPage();
  let showWifiTrial = false;
  if (process.env.IVB_WIFI_FINGERPRINT_TRIAL_ENABLED === "true") {
    const { data } = await serviceClient().from("wifi_trial_authorizations").select("student_id")
      .eq("student_id", student.studentId).is("revoked_at", null).maybeSingle();
    showWifiTrial = Boolean(data);
  }

  return (
    <div className="flex min-h-dvh flex-col pb-24">
      <StudentTopBar name={student.profile.full_name} />
      <main className="mx-auto flex w-full max-w-(--container-page) flex-1 flex-col gap-lg px-md pt-lg md:px-lg">
        {children}
      </main>
      <StudentBottomNav showWifiTrial={showWifiTrial} />
    </div>
  );
}
