-- IVB Smart Attendance — Migration 05
-- Seed the fixed capability set. This is reference data, not dev seed data: the application
-- cannot enforce authorization without it, so it ships in a migration.

-- The Staff Access screen must render a non-grantable capability as DISABLED WITH THE REASON,
-- not hide it — an admin should be able to see that the limit exists and why. Storing the
-- reason here keeps that copy next to the rule it explains.
alter table public.capabilities
  add column if not exists not_grantable_reason text;

alter table public.capabilities
  add constraint capabilities_reason_required_when_locked
  check (is_grantable or not_grantable_reason is not null);

insert into public.capabilities (code, label, description, is_grantable, not_grantable_reason, sort_order) values
  ('MANAGE_STUDENTS',     'Manage students',       'Create, edit and deactivate students; manage classes and departments.',        true,  null, 10),
  ('RESET_STUDENT_PIN',   'Reset student PIN',     'Reset a student''s PIN. Deliberately separate from Manage students because it is the impersonation lever.', true, null, 20),
  ('MANAGE_ALL_LECTURES', 'Manage all lectures',   'Create and edit any guest lecture, not only their own.',                       true,  null, 30),
  ('VIEW_ALL_REPORTS',    'View all reports',      'Attendance reports across every lecture and every class.',                     true,  null, 40),
  ('EXPORT_ATTENDANCE',   'Export attendance',     'CSV export of any attendance register.',                                       true,  null, 50),
  ('MANAGE_NETWORKS',     'Manage campus network', 'Add, edit and deactivate the campus network CIDR ranges.',                     true,  null, 60),
  ('VIEW_AUDIT_LOGS',     'View audit log',        'Read the audit trail of administrative actions.',                              true,  null, 70),
  ('MANAGE_FACULTY',      'Manage staff',          'Create, edit and deactivate staff accounts, and reset staff credentials.',     false,
     'Whoever can edit staff accounts can create an administrator. Reserved to base-role admins.', 80),
  ('MANAGE_STAFF_ACCESS', 'Manage staff access',   'Grant and revoke capabilities for other staff.',                               false,
     'Grantable would mean a teacher handed this one switch could grant themselves every other switch. This is the privilege-escalation hole — it stays closed.', 90);;
