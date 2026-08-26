import { requireAdminPage } from "@/lib/auth/context";
import { serviceClient } from "@/lib/supabase/service";
import { StaffAccessBoard, type CapabilityRow, type StaffRow } from "@/app/admin/staff-access/StaffAccessBoard";

export const dynamic = "force-dynamic";

/**
 * Staff Access — an admin switching parts of the admin dashboard on and off for a teacher.
 *
 * The page is gated on base_role = 'admin', and every toggle it renders posts to an
 * endpoint that re-checks the same thing before calling ivb_set_capability(), which checks
 * it a third time inside the transaction. Three layers, because this screen is the one
 * that decides who else gets power.
 */
export default async function StaffAccessPage() {
  const admin = await requireAdminPage();
  const client = serviceClient();

  const [{ data: capabilities }, { data: staff }, { data: grants }] = await Promise.all([
    client
      .from("capabilities")
      .select("code, label, description, is_grantable, not_grantable_reason")
      .order("sort_order"),
    client
      .from("faculty")
      .select("id, full_name, email, staff_code, department, base_role, status")
      .eq("status", "active")
      .order("full_name"),
    client
      .from("capability_grants")
      .select("faculty_id, capability_code")
      .is("revoked_at", null),
  ]);

  const grantsByFaculty = new Map<string, string[]>();
  for (const grant of grants ?? []) {
    grantsByFaculty.set(grant.faculty_id, [
      ...(grantsByFaculty.get(grant.faculty_id) ?? []),
      grant.capability_code,
    ]);
  }

  const rows: StaffRow[] = (staff ?? []).map((person) => ({
    ...person,
    implicit_all: person.base_role === "admin",
    granted: grantsByFaculty.get(person.id) ?? [],
    is_self: person.id === admin.facultyId,
  }));

  return (
    <>
      <header className="flex flex-col gap-xs">
        <h1 className="text-headline-lg font-geist text-on-surface">Staff access</h1>
        <p className="max-w-2xl text-body-md text-on-surface-variant">
          Delegate individual admin-dashboard screens to a teacher. Every flip is written to the
          audit log and takes effect on that teacher&apos;s very next request — there is no
          re-login and no waiting for a session to expire.
        </p>
      </header>

      <StaffAccessBoard capabilities={(capabilities ?? []) as CapabilityRow[]} staff={rows} />
    </>
  );
}
