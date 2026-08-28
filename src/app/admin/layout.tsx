import { requireAdminPage } from "@/lib/auth/context";
import { SideNav, type NavItem } from "@/components/nav/SideNav";
import { ADMIN_SCREENS } from "@/lib/auth/capabilities";

export const dynamic = "force-dynamic";

/**
 * /admin is base-role admin only.
 *
 * A teacher who has been granted, say, VIEW_ALL_REPORTS reaches that ONE screen from the
 * "Admin tools" group in their own /faculty sidebar. They do not get the admin shell, and
 * they never see the list of everything else that lives here.
 */
export default async function AdminLayout({ children }: LayoutProps<"/admin">) {
  const admin = await requireAdminPage();

  // An admin holds every capability, so every screen is listed. The ones that do not exist
  // yet are listed as disabled rather than as links that would 404.
  const items: NavItem[] = [
    { href: "/admin", label: "Overview", icon: "dashboard" },
    ...ADMIN_SCREENS.map((screen) => ({
      href: screen.href,
      label: screen.label,
      icon: screen.icon,
      built: screen.built,
    })),
    // Not in ADMIN_SCREENS on purpose: that list is the set an admin can DELEGATE, and
    // these switches change the rules for every student at once. They stay with the base
    // role, so they never appear in a teacher's "Admin tools" group.
    { href: "/admin/settings", label: "Settings", icon: "settings" },
  ];

  return (
    <div className="font-body flex min-h-dvh flex-col lg:h-dvh lg:flex-row lg:overflow-hidden">
      <SideNav
        items={items}
        capabilities={admin.capabilities}
        baseRole={admin.baseRole}
        profile={{
          full_name: admin.profile.full_name,
          email: admin.profile.email,
          department: admin.profile.department,
        }}
      />
      <main className="flex flex-1 flex-col gap-lg bg-surface p-margin md:p-xl lg:overflow-y-auto">
        {children}
      </main>
    </div>
  );
}
