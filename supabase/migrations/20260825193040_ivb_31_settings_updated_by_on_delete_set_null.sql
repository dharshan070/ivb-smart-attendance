-- IVB Smart Attendance — Migration 31
-- Found by ivb_test_device_binding()'s cleanup, and it is a real flaw rather than a test
-- artefact: app_settings.updated_by defaulted to NO ACTION, so once a staff member had
-- changed any setting, their account could never be deleted.
--
-- "Who last changed this setting" is a convenience shown in the admin UI. The RECORD of the
-- change lives in audit_logs, which keeps the actor id regardless. So the reference can be
-- cleared without losing anything that matters, and a departing administrator should not
-- leave a row nobody can remove.

alter table public.app_settings
  drop constraint app_settings_updated_by_fkey;

alter table public.app_settings
  add constraint app_settings_updated_by_fkey
  foreign key (updated_by) references public.faculty(id) on delete set null;

comment on column public.app_settings.updated_by is
  'Convenience only — cleared if the staff member is deleted. audit_logs holds the durable
   record of who changed what, and is never cleared.';;
