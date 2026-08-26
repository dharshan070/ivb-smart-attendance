import Link from "next/link";

import { requireAdminPage } from "@/lib/auth/context";
import { Card, CardBody, Data, Icon, StatLabel } from "@/components/ui";
import { serviceClient } from "@/lib/supabase/service";

export const dynamic = "force-dynamic";

export default async function AdminOverview() {
  await requireAdminPage();
  const client = serviceClient();

  const [students, staff, lectures, activeGrants] = await Promise.all([
    client.from("students").select("id", { count: "exact", head: true }).eq("status", "active"),
    client.from("faculty").select("id", { count: "exact", head: true }).eq("status", "active"),
    client.from("guest_lectures").select("id", { count: "exact", head: true }),
    client.from("capability_grants").select("id", { count: "exact", head: true }).is("revoked_at", null),
  ]);

  const tiles = [
    { label: "Active students", value: students.count ?? 0, icon: "group" },
    { label: "Active staff", value: staff.count ?? 0, icon: "badge" },
    { label: "Guest lectures", value: lectures.count ?? 0, icon: "calendar_month" },
    { label: "Delegated capabilities", value: activeGrants.count ?? 0, icon: "admin_panel_settings" },
  ];

  return (
    <>
      <header className="flex items-center justify-between">
        <h1 className="text-headline-lg font-geist text-on-surface">Overview</h1>
      </header>

      <section className="grid grid-cols-2 gap-sm lg:grid-cols-4">
        {tiles.map((tile) => (
          <Card key={tile.label}>
            <CardBody className="flex flex-col gap-xs">
              <StatLabel>
                <Icon name={tile.icon} size={16} />
                {tile.label}
              </StatLabel>
              <Data className="mt-1 text-headline-lg text-on-surface">{tile.value}</Data>
            </CardBody>
          </Card>
        ))}
      </section>

      <Card>
        <CardBody className="flex flex-col gap-sm">
          <h2 className="text-headline-sm font-geist text-on-surface">Staff access</h2>
          <p className="text-body-md text-on-surface-variant">
            Switch individual admin-dashboard capabilities on and off for a named teacher. A
            change takes effect on their very next request — no re-login, no waiting for a
            session to expire.
          </p>
          <Link
            href="/admin/staff-access"
            className="mt-sm inline-flex w-fit items-center gap-sm rounded-control border border-hairline px-md py-sm text-label-caps uppercase text-on-surface transition-colors hover:bg-surface-raised"
          >
            <Icon name="admin_panel_settings" size={16} />
            Open staff access
          </Link>
        </CardBody>
      </Card>
    </>
  );
}
