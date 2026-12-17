-- =====================================================================
-- Alwaad-Munjaz: core entities needed from Phase 2 onwards
-- (reference data, riders, rider accounts, employees, import history)
-- Finance, payroll, fleet and orders tables arrive in later migrations.
-- =====================================================================

-- ---------- reference data -------------------------------------------
create table if not exists public.cities (
  id         uuid primary key default gen_random_uuid(),
  name_ar    text not null,
  name_en    text not null,
  is_active  boolean not null default true,
  created_at timestamptz not null default now(),
  unique (name_en)
);

create table if not exists public.delivery_platforms (
  id         uuid primary key default gen_random_uuid(),
  code       text not null unique,          -- e.g. hungerstation, jahez
  name_ar    text not null,
  name_en    text not null,
  is_active  boolean not null default true,
  -- future API integration config lives server-side only (no secrets here)
  integration_status text not null default 'none'
    check (integration_status in ('none','configured','active','error')),
  created_at timestamptz not null default now()
);

-- ---------- import history -------------------------------------------
create table if not exists public.import_history (
  id             uuid primary key default gen_random_uuid(),
  kind           text not null check (kind in ('accounts','riders','employees','orders','other')),
  file_name      text not null,
  storage_path   text,                      -- private bucket "imports"
  status         text not null default 'draft'
                   check (status in ('draft','validated','imported','failed','cancelled')),
  column_mapping jsonb,
  total_rows     int not null default 0,
  imported_rows  int not null default 0,
  skipped_rows   int not null default 0,
  failed_rows    int not null default 0,
  duplicate_rows int not null default 0,
  errors         jsonb not null default '[]',
  created_by     uuid references auth.users(id) default auth.uid(),
  created_at     timestamptz not null default now(),
  completed_at   timestamptz
);

-- ---------- riders ---------------------------------------------------
create table if not exists public.riders (
  id               uuid primary key default gen_random_uuid(),
  rider_code       text not null unique,        -- original company Rider ID
  full_name        text not null,
  nationality      text,
  national_id      text unique,                 -- National ID / Iqama
  phone            text,
  email            text,
  address          text,
  joining_date     date,
  employment_status text not null default 'active'
                     check (employment_status in ('active','inactive','suspended','terminated','pending_review')),
  city_id          uuid references public.cities(id) on delete set null,
  platform_id      uuid references public.delivery_platforms(id) on delete set null,
  supervisor_id    uuid references public.profiles(id) on delete set null,
  profile_id       uuid unique references public.profiles(id) on delete set null, -- login account
  extra            jsonb not null default '{}',  -- any additional columns from the source file
  import_id        uuid references public.import_history(id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index if not exists riders_city_idx     on public.riders(city_id);
create index if not exists riders_platform_idx on public.riders(platform_id);
create index if not exists riders_status_idx   on public.riders(employment_status);
create index if not exists riders_name_idx     on public.riders using gin (to_tsvector('simple', full_name));

-- ---------- rider accounts (company Account IDs) ---------------------
-- One row per original account from the accounts file. Passwords are
-- NEVER stored: logins are created in Supabase Auth server-side and the
-- user must set a new password.
create table if not exists public.rider_accounts (
  id            uuid primary key default gen_random_uuid(),
  account_code  text not null unique,          -- original Account ID
  username      text unique,
  rider_id      uuid unique references public.riders(id) on delete set null,
  profile_id    uuid unique references public.profiles(id) on delete set null,
  status        public.account_status not null default 'pending',
  extra         jsonb not null default '{}',
  import_id     uuid references public.import_history(id) on delete set null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

-- ---------- employees ------------------------------------------------
create table if not exists public.employees (
  id               uuid primary key default gen_random_uuid(),
  employee_code    text not null unique,
  full_name        text not null,
  nationality      text,
  national_id      text unique,
  national_id_expiry date,
  phone            text,
  email            text,
  department       text,
  job_title        text,
  joining_date     date,
  employment_status text not null default 'active'
                     check (employment_status in ('active','inactive','on_leave','terminated')),
  profile_id       uuid unique references public.profiles(id) on delete set null,
  extra            jsonb not null default '{}',
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

-- ---------- triggers -------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['riders','rider_accounts','employees'] loop
    execute format('drop trigger if exists %1$s_touch on public.%1$s', t);
    execute format('create trigger %1$s_touch before update on public.%1$s
                    for each row execute function public.touch_updated_at()', t);
  end loop;
  foreach t in array array['cities','delivery_platforms','riders','rider_accounts','employees','import_history'] loop
    execute format('drop trigger if exists %1$s_audit on public.%1$s', t);
    execute format('create trigger %1$s_audit after insert or update or delete on public.%1$s
                    for each row execute function public.audit_trigger()', t);
  end loop;
end $$;

-- ---------- RLS ------------------------------------------------------
alter table public.cities             enable row level security;
alter table public.delivery_platforms enable row level security;
alter table public.import_history     enable row level security;
alter table public.riders             enable row level security;
alter table public.rider_accounts     enable row level security;
alter table public.employees          enable row level security;

-- generic CRUD policies driven by has_permission(module, action)
create or replace function public._crud_policies(p_table text, p_module text)
returns void language plpgsql as $$
begin
  execute format('drop policy if exists %1$s_ins on public.%1$s', p_table);
  execute format('drop policy if exists %1$s_upd on public.%1$s', p_table);
  execute format('drop policy if exists %1$s_del on public.%1$s', p_table);
  execute format('create policy %1$s_ins on public.%1$s for insert to authenticated
                  with check (public.has_permission(%2$L,''create''))', p_table, p_module);
  execute format('create policy %1$s_upd on public.%1$s for update to authenticated
                  using (public.has_permission(%2$L,''edit''))
                  with check (public.has_permission(%2$L,''edit''))', p_table, p_module);
  execute format('create policy %1$s_del on public.%1$s for delete to authenticated
                  using (public.has_permission(%2$L,''delete''))', p_table, p_module);
end $$;

select public._crud_policies('cities','cities');
select public._crud_policies('delivery_platforms','platforms');
select public._crud_policies('riders','riders');
select public._crud_policies('rider_accounts','users');
select public._crud_policies('employees','employees');
select public._crud_policies('import_history','data_import');
drop function public._crud_policies(text, text);

-- reference data is readable by every active user (needed for labels)
drop policy if exists cities_sel on public.cities;
create policy cities_sel on public.cities for select to authenticated
  using (public.has_permission('dashboard','view') or public.has_permission('cities','view')
         or exists (select 1 from public.profiles p where p.id = auth.uid() and p.status = 'active'));
drop policy if exists delivery_platforms_sel on public.delivery_platforms;
create policy delivery_platforms_sel on public.delivery_platforms for select to authenticated
  using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.status = 'active'));

-- riders: module viewers, or the rider themself (own record only)
drop policy if exists riders_sel on public.riders;
create policy riders_sel on public.riders for select to authenticated
  using (public.has_permission('riders','view')
         or (profile_id = auth.uid()
             and exists (select 1 from public.profiles p where p.id = auth.uid() and p.status = 'active')));

drop policy if exists rider_accounts_sel on public.rider_accounts;
create policy rider_accounts_sel on public.rider_accounts for select to authenticated
  using (public.has_permission('users','view') or profile_id = auth.uid());

drop policy if exists employees_sel on public.employees;
create policy employees_sel on public.employees for select to authenticated
  using (public.has_permission('employees','view') or profile_id = auth.uid());

drop policy if exists import_history_sel on public.import_history;
create policy import_history_sel on public.import_history for select to authenticated
  using (public.has_permission('data_import','view'));

-- ---------- storage: private bucket for import files ------------------
do $$ begin
  if exists (select 1 from pg_namespace where nspname = 'storage') then
    insert into storage.buckets (id, name, public) values ('imports','imports', false)
      on conflict (id) do nothing;
    execute 'drop policy if exists imports_read on storage.objects';
    execute 'drop policy if exists imports_write on storage.objects';
    execute $p$create policy imports_read on storage.objects for select to authenticated
             using (bucket_id = 'imports' and public.has_permission('data_import','view'))$p$;
    execute $p$create policy imports_write on storage.objects for insert to authenticated
             with check (bucket_id = 'imports' and public.has_permission('data_import','create'))$p$;
  end if;
end $$;
