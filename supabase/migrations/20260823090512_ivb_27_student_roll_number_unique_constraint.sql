-- IVB Smart Attendance — Migration 27
-- Found the first time the seed script actually ran.
--
-- The specification lists students.roll_number as BOTH `text unique not null` and a
-- `unique (lower(roll_number))` index. I created only the second. The functional index does
-- enforce uniqueness, so nothing was ever at risk of a duplicate — but a functional index is
-- not something ON CONFLICT can target, so every upsert keyed on roll_number failed with
-- "no unique or exclusion constraint matching the ON CONFLICT specification".
--
-- Both belong here. The plain constraint is what upserts and foreign keys can name; the
-- lower() index is what stops "21CS001" and "21cs001" being two different students.

alter table public.students
  add constraint students_roll_number_key unique (roll_number);

comment on constraint students_roll_number_key on public.students is
  'Exact-match uniqueness, and the target an upsert can name. Case-insensitive uniqueness is
   enforced separately by students_roll_number_lower_key.';;
