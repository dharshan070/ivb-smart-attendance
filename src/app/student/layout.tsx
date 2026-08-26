import { requireStudentPage } from "@/lib/auth/context";
import { StudentBottomNav, StudentTopBar } from "@/components/nav/StudentNav";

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

  return (
    <div className="flex min-h-dvh flex-col pb-24">
      <StudentTopBar name={student.profile.full_name} />
      <main className="mx-auto flex w-full max-w-(--container-page) flex-1 flex-col gap-lg px-md pt-lg md:px-lg">
        {children}
      </main>
      <StudentBottomNav />
    </div>
  );
}
