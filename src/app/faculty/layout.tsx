import { requireStaffPage } from "@/lib/auth/context";
import { SideNav, type NavItem } from "@/components/nav/SideNav";

export const dynamic = "force-dynamic";

const FACULTY_ITEMS: NavItem[] = [
  { href: "/faculty", label: "My lectures", icon: "calendar_today" },
];

export default async function FacultyLayout({ children }: LayoutProps<"/faculty">) {
  const staff = await requireStaffPage();

  return (
    <div className="font-body flex min-h-dvh flex-col lg:h-dvh lg:flex-row lg:overflow-hidden">
      {/* Capabilities come from THIS request's resolution. Revoke one and the "Admin
          tools" group loses that entry on the teacher's very next page load. */}
      <SideNav
        items={FACULTY_ITEMS}
        capabilities={staff.capabilities}
        baseRole={staff.baseRole}
        profile={{
          full_name: staff.profile.full_name,
          email: staff.profile.email,
          department: staff.profile.department,
        }}
      />
      <main className="flex flex-1 flex-col gap-lg bg-surface p-margin md:p-xl lg:overflow-y-auto">
        {children}
      </main>
    </div>
  );
}
