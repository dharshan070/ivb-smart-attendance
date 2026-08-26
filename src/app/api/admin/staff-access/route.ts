import { requireAdmin } from "@/lib/auth/context";
import { CAPABILITIES } from "@/lib/auth/capabilities";
import { json, route } from "@/lib/http";
import { serviceClient } from "@/lib/supabase/service";

export const dynamic = "force-dynamic";

/**
 * The Staff Access screen's data.
 *
 * Restricted to base_role = 'admin', not merely to holders of MANAGE_STAFF_ACCESS —
 * because MANAGE_STAFF_ACCESS is non-grantable, those are the same set today, and
 * checking base_role directly means they stay the same set even if that ever changes.
 */
export const GET = route(async () => {
  const admin = await requireAdmin();
  void CAPABILITIES;

  const client = serviceClient();

  const [{ data: capabilities }, { data: staff }, { data: grants }] = await Promise.all([
    client
      .from("capabilities")
      .select("code, label, description, is_grantable, not_grantable_reason, sort_order")
      .order("sort_order"),
    client
      .from("faculty")
      .select("id, full_name, email, staff_code, department, base_role, status")
      .order("full_name"),
    client
      .from("capability_grants")
      .select("faculty_id, capability_code, granted_at, granted_by")
      .is("revoked_at", null),
  ]);

  const grantsByFaculty = new Map<string, string[]>();
  for (const grant of grants ?? []) {
    const existing = grantsByFaculty.get(grant.faculty_id) ?? [];
    existing.push(grant.capability_code);
    grantsByFaculty.set(grant.faculty_id, existing);
  }

  return json({
    capabilities: capabilities ?? [],
    staff: (staff ?? []).map((person) => ({
      ...person,
      // An admin holds everything implicitly and has no grant rows — showing an empty list
      // for them would read as "this admin can do nothing".
      implicit_all: person.base_role === "admin",
      granted: grantsByFaculty.get(person.id) ?? [],
      is_self: person.id === admin.facultyId,
    })),
  });
});
