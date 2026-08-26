-- IVB Smart Attendance — Migration 35
-- Remove the ivb_record_face_check overload that migration 33 created by accident.
--
-- Migration 33 added p_metadata and said "same signature otherwise, so existing callers
-- keep working". It is not the same signature: `create or replace function` matches on the
-- ARGUMENT LIST, so adding a parameter defines a SECOND function rather than replacing the
-- first. Both then answered to a nine-argument call, and Postgres refused to choose:
--
--   function public.ivb_record_face_check(...) is not unique
--
-- which is what ivb_test_face_wiring has been failing on. The API routes were unaffected —
-- they all pass p_metadata explicitly, so they resolve to the ten-argument version.
--
-- Dropping the old one is safe precisely because the survivor defaults p_metadata to null,
-- so a nine-argument call now lands on it and means exactly what it used to mean.

drop function if exists public.ivb_record_face_check(
  uuid, uuid, text, text, text, text, numeric, numeric, text);;
