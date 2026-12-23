-- =====================================================================
-- Phase 3c: Employees module (company staff, not riders)
-- =====================================================================
alter table public.employees add column if not exists full_name_ar    text;
alter table public.employees add column if not exists city_id         uuid references public.cities(id) on delete set null;
alter table public.employees add column if not exists passport_number text;
alter table public.employees add column if not exists passport_expiry date;
alter table public.employees add column if not exists notes           text;

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'employees_passport_number_key') then
    alter table public.employees add constraint employees_passport_number_key unique (passport_number);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'employees_national_id_format') then
    alter table public.employees add constraint employees_national_id_format
      check (national_id is null or national_id ~ '^[12][0-9]{9}$') not valid;
  end if;
end $$;

create index if not exists employees_city_idx   on public.employees(city_id);
create index if not exists employees_status_idx on public.employees(employment_status);

-- import history can record employee files (already allowed), nothing else to change.
