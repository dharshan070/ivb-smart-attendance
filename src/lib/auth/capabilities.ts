/**
 * Capability codes.
 *
 * Client-safe: the navigation renders from the list `/api/me` returns. That list is FOR
 * RENDERING ONLY. Every page and every endpoint re-checks server-side against
 * resolve_capabilities() on that request. A hidden nav item is not an access control, and
 * nothing in this file is either.
 */

export const CAPABILITIES = {
  MANAGE_STUDENTS: "MANAGE_STUDENTS",
  RESET_STUDENT_PIN: "RESET_STUDENT_PIN",
  MANAGE_ALL_LECTURES: "MANAGE_ALL_LECTURES",
  VIEW_ALL_REPORTS: "VIEW_ALL_REPORTS",
  EXPORT_ATTENDANCE: "EXPORT_ATTENDANCE",
  MANAGE_NETWORKS: "MANAGE_NETWORKS",
  VIEW_AUDIT_LOGS: "VIEW_AUDIT_LOGS",
  MANAGE_FACULTY: "MANAGE_FACULTY",
  MANAGE_STAFF_ACCESS: "MANAGE_STAFF_ACCESS",
  APPROVE_DEVICE_REBIND: "APPROVE_DEVICE_REBIND",
} as const;

export type CapabilityCode = (typeof CAPABILITIES)[keyof typeof CAPABILITIES];

/**
 * The two capabilities that can never be delegated, mirrored here from the database seed
 * so the UI can explain the limit without a round trip. The database is still the
 * authority — ivb_set_capability() refuses them regardless of what this constant says.
 */
export const NON_GRANTABLE: readonly CapabilityCode[] = [
  CAPABILITIES.MANAGE_FACULTY,
  CAPABILITIES.MANAGE_STAFF_ACCESS,
];

export function isGrantable(code: string): boolean {
  return !NON_GRANTABLE.includes(code as CapabilityCode);
}

/** Which admin screen each capability unlocks, for building the "Admin tools" group. */
export interface AdminScreen {
  capability: CapabilityCode;
  href: string;
  label: string;
  icon: string;
  /**
   * Whether the screen behind this capability actually exists yet.
   *
   * A capability can be genuinely granted before its screen is built. Linking to a page
   * that 404s would be worse than a disabled control, and silently hiding it would
   * misrepresent what the person was granted. So an unbuilt screen renders as a disabled
   * row saying so — the same rule as an unimplemented verification check.
   *
   * Set to true as each screen lands. Nothing else needs to change.
   */
  built: boolean;
}

export const ADMIN_SCREENS: readonly AdminScreen[] = [
  { capability: CAPABILITIES.MANAGE_ALL_LECTURES, href: "/faculty", label: "All lectures", icon: "calendar_month", built: true },
  { capability: CAPABILITIES.MANAGE_STAFF_ACCESS, href: "/admin/staff-access", label: "Staff access", icon: "admin_panel_settings", built: true },
  { capability: CAPABILITIES.MANAGE_STUDENTS, href: "/admin/students", label: "Students", icon: "group", built: true },
  { capability: CAPABILITIES.VIEW_ALL_REPORTS, href: "/admin/reports", label: "Reports", icon: "summarize", built: true },
  { capability: CAPABILITIES.MANAGE_NETWORKS, href: "/admin/networks", label: "Campus network", icon: "lan", built: true },
  { capability: CAPABILITIES.VIEW_AUDIT_LOGS, href: "/admin/audit", label: "Audit log", icon: "receipt_long", built: true },
  { capability: CAPABILITIES.MANAGE_FACULTY, href: "/admin/staff", label: "Staff", icon: "badge", built: true },
  { capability: CAPABILITIES.APPROVE_DEVICE_REBIND, href: "/admin/devices", label: "Device changes", icon: "devices", built: true },
];

/**
 * Build a teacher's "Admin tools" group.
 *
 * Returns ONLY the screens they hold. No greyed-out teasers for the rest: a capability a
 * teacher does not hold does not appear at all, because a disabled row still tells them
 * what exists and invites them to ask why they cannot have it.
 */
export function grantedAdminScreens(capabilities: readonly string[]): AdminScreen[] {
  return ADMIN_SCREENS.filter((screen) => capabilities.includes(screen.capability));
}
