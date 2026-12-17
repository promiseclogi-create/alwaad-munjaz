-- =====================================================================
-- Alwaad-Munjaz: foundation (accounts, roles, permissions, audit)
-- =====================================================================
-- Permission model
--   * Every user has one row in public.profiles (1:1 with auth.users).
--   * A profile has one role. A role grants (module, action) pairs.
--   * Per-user overrides in user_permissions grant or revoke single pairs
--     on top of the role (granted = false revokes).
--   * is_super_admin bypasses everything. Only a super admin can change
--     roles, permissions, admin flags or account status.
--   * Inactive accounts get no permissions at all (and are banned in
--     Supabase Auth by the admin-users edge function).
-- =====================================================================

create extension if not exists pgcrypto;

-- ---------- enums ----------------------------------------------------
do $$ begin
  create type public.permission_action as enum
    ('view','create','edit','delete','approve','export');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.account_status as enum ('active','inactive','pending');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.account_type as enum ('admin','employee','rider');
exception when duplicate_object then null; end $$;

-- ---------- modules --------------------------------------------------
create table if not exists public.modules (
  key         text primary key,
  name_ar     text not null,
  name_en     text not null,
  group_key   text not null,
  sort_order  int  not null default 0,
  -- actions that make sense for this module
  actions     public.permission_action[] not null
                default '{view,create,edit,delete,export}'
);

insert into public.modules (key, name_ar, name_en, group_key, sort_order, actions) values
  ('dashboard',        'لوحة التحكم',          'Dashboard',          'main',       10, '{view,export}'),
  ('riders',           'المناديب',             'Riders',             'operations', 20, '{view,create,edit,delete,export}'),
  ('orders',           'طلبات التوصيل',        'Delivery Orders',    'operations', 21, '{view,create,edit,delete,export}'),
  ('performance',      'الأداء',               'Performance',        'operations', 22, '{view,export}'),
  ('cities',           'المدن',                'Cities',             'operations', 23, '{view,create,edit,delete}'),
  ('platforms',        'منصات التوصيل',        'Delivery Platforms', 'operations', 24, '{view,create,edit,delete}'),
  ('employees',        'الموظفون',             'Employees',          'hr',         30, '{view,create,edit,delete,export}'),
  ('attendance',       'الحضور',               'Attendance',         'hr',         31, '{view,create,edit,delete,approve,export}'),
  ('contracts',        'العقود',               'Contracts',          'hr',         32, '{view,create,edit,delete,export}'),
  ('leave',            'الإجازات',             'Leave Management',   'hr',         33, '{view,create,edit,delete,approve,export}'),
  ('income',           'الإيرادات',            'Income',             'finance',    40, '{view,create,edit,delete,approve,export}'),
  ('expenses',         'المصروفات',            'Expenses',           'finance',    41, '{view,create,edit,delete,approve,export}'),
  ('advances',         'السلف',                'Advances',           'finance',    42, '{view,create,edit,delete,approve,export}'),
  ('payroll',          'الرواتب',              'Payroll',            'finance',    43, '{view,create,edit,delete,approve,export}'),
  ('finance_reports',  'التقارير المالية',     'Financial Reports',  'finance',    44, '{view,export}'),
  ('vehicles',         'المركبات',             'Vehicles',           'fleet',      50, '{view,create,edit,delete,export}'),
  ('maintenance',      'الصيانة',              'Maintenance',        'fleet',      51, '{view,create,edit,delete,export}'),
  ('ops_reports',      'التقارير التشغيلية',   'Operational Reports','reports',    60, '{view,export}'),
  ('hr_reports',       'تقارير الموظفين',      'Employee Reports',   'reports',    61, '{view,export}'),
  ('users',            'المستخدمون',           'Users',              'admin',      70, '{view,create,edit,delete,export}'),
  ('roles',            'الأدوار والصلاحيات',   'Roles & Permissions','admin',      71, '{view,create,edit,delete}'),
  ('data_import',      'استيراد البيانات',     'Data Import',        'admin',      72, '{view,create,approve}'),
  ('notifications',    'الإشعارات',            'Notifications',      'admin',      73, '{view,create,edit,delete}'),
  ('audit_logs',       'سجل التدقيق',          'Audit Logs',         'admin',      74, '{view,export}'),
  ('settings',         'إعدادات النظام',       'System Settings',    'admin',      75, '{view,edit}')
on conflict (key) do update set
  name_ar = excluded.name_ar, name_en = excluded.name_en,
  group_key = excluded.group_key, sort_order = excluded.sort_order,
  actions = excluded.actions;

-- ---------- roles ----------------------------------------------------
create table if not exists public.roles (
  id          uuid primary key default gen_random_uuid(),
  key         text unique,                     -- set for built-in templates
  name_ar     text not null,
  name_en     text not null,
  description text,
  is_system   boolean not null default false,  -- templates: editable, not deletable
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create table if not exists public.role_permissions (
  role_id    uuid not null references public.roles(id) on delete cascade,
  module_key text not null references public.modules(key) on delete cascade,
  action     public.permission_action not null,
  primary key (role_id, module_key, action)
);

-- ---------- profiles -------------------------------------------------
create table if not exists public.profiles (
  id              uuid primary key references auth.users(id) on delete cascade,
  account_code    text unique,          -- original company Account ID (imported)
  username        text unique,
  full_name       text not null default '',
  email           text,
  phone           text,
  department      text,
  account_type    public.account_type not null default 'employee',
  role_id         uuid references public.roles(id) on delete set null,
  is_super_admin  boolean not null default false,
  is_admin        boolean not null default false,  -- granted by a super admin
  status          public.account_status not null default 'active',
  preferred_lang  text not null default 'ar' check (preferred_lang in ('ar','en')),
  must_reset_password boolean not null default false,
  last_login_at   timestamptz,
  created_by      uuid references auth.users(id),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index if not exists profiles_role_idx   on public.profiles(role_id);
create index if not exists profiles_status_idx on public.profiles(status);

create table if not exists public.user_permissions (
  user_id    uuid not null references public.profiles(id) on delete cascade,
  module_key text not null references public.modules(key) on delete cascade,
  action     public.permission_action not null,
  granted    boolean not null,           -- true = grant, false = revoke
  created_at timestamptz not null default now(),
  created_by uuid references auth.users(id),
  primary key (user_id, module_key, action)
);

-- ---------- audit log ------------------------------------------------
create table if not exists public.audit_logs (
  id          bigint generated always as identity primary key,
  user_id     uuid,
  action      text not null,             -- insert / update / delete / login / export / ...
  table_name  text,
  record_id   text,
  old_values  jsonb,
  new_values  jsonb,
  details     jsonb,
  created_at  timestamptz not null default now()
);
create index if not exists audit_logs_created_idx on public.audit_logs(created_at desc);
create index if not exists audit_logs_table_idx   on public.audit_logs(table_name, record_id);
create index if not exists audit_logs_user_idx    on public.audit_logs(user_id);

-- =====================================================================
-- Permission helpers (security definer, fixed search_path)
-- =====================================================================
create or replace function public.is_super_admin(uid uuid default auth.uid())
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select p.is_super_admin and p.status = 'active'
                   from public.profiles p where p.id = uid), false);
$$;

create or replace function public.is_admin(uid uuid default auth.uid())
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select (p.is_super_admin or p.is_admin) and p.status = 'active'
                   from public.profiles p where p.id = uid), false);
$$;

create or replace function public.has_permission(
  p_module text, p_action public.permission_action, uid uuid default auth.uid())
returns boolean language plpgsql stable security definer set search_path = public as $$
declare
  prof public.profiles%rowtype;
  override boolean;
begin
  if uid is null then return false; end if;
  select * into prof from public.profiles where id = uid;
  if not found or prof.status <> 'active' then return false; end if;
  if prof.is_super_admin then return true; end if;

  select up.granted into override from public.user_permissions up
   where up.user_id = uid and up.module_key = p_module and up.action = p_action;
  if found then return override; end if;

  -- delegated admins get everything except admin-only security modules
  if prof.is_admin and p_module not in ('roles','settings') then return true; end if;

  return exists (select 1 from public.role_permissions rp
                  where rp.role_id = prof.role_id
                    and rp.module_key = p_module and rp.action = p_action);
end $$;

-- effective permissions of the current user (used by the frontend)
create or replace function public.my_permissions()
returns table (module_key text, action public.permission_action)
language sql stable security definer set search_path = public as $$
  select m.key, a.action
    from public.modules m
    cross join lateral unnest(m.actions) as a(action)
   where public.has_permission(m.key, a.action, auth.uid());
$$;

-- effective permissions of any user (admins only, for the access summary)
create or replace function public.user_effective_permissions(p_user uuid)
returns table (module_key text, action public.permission_action)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.has_permission('users','view') then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  return query
    select m.key, a.action
      from public.modules m
      cross join lateral unnest(m.actions) as a(action)
     where public.has_permission(m.key, a.action, p_user);
end $$;

-- =====================================================================
-- Audit trigger (generic). Writes run as definer so users cannot forge
-- or edit audit rows themselves.
-- =====================================================================
create or replace function public.audit_trigger()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  rid text;
begin
  if tg_op = 'DELETE' then
    rid := coalesce(to_jsonb(old)->>'id', null);
    insert into public.audit_logs(user_id, action, table_name, record_id, old_values)
    values (auth.uid(), 'delete', tg_table_name, rid, to_jsonb(old));
    return old;
  elsif tg_op = 'UPDATE' then
    if to_jsonb(old) = to_jsonb(new) then return new; end if;
    rid := coalesce(to_jsonb(new)->>'id', null);
    insert into public.audit_logs(user_id, action, table_name, record_id, old_values, new_values)
    values (auth.uid(), 'update', tg_table_name, rid, to_jsonb(old), to_jsonb(new));
    return new;
  else
    rid := coalesce(to_jsonb(new)->>'id', null);
    insert into public.audit_logs(user_id, action, table_name, record_id, new_values)
    values (auth.uid(), 'insert', tg_table_name, rid, to_jsonb(new));
    return new;
  end if;
end $$;

-- generic updated_at
create or replace function public.touch_updated_at()
returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end $$;

-- ---------- guard: only super admins change security fields ----------
create or replace function public.guard_profile_security_fields()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  -- service role (edge functions / migrations) has no auth.uid()
  if auth.uid() is null then return new; end if;
  if public.is_super_admin() then
    -- a super admin cannot demote or deactivate themselves (avoid lock-out)
    if new.id = auth.uid() and (not new.is_super_admin or new.status <> 'active') then
      raise exception 'cannot remove your own super admin access' using errcode = '42501';
    end if;
    return new;
  end if;
  if new.is_super_admin is distinct from old.is_super_admin
     or new.is_admin     is distinct from old.is_admin
     or new.role_id      is distinct from old.role_id
     or new.status       is distinct from old.status
     or new.account_type is distinct from old.account_type
     or new.account_code is distinct from old.account_code then
    raise exception 'only a super admin can change access fields' using errcode = '42501';
  end if;
  return new;
end $$;

drop trigger if exists profiles_guard on public.profiles;
create trigger profiles_guard before update on public.profiles
  for each row execute function public.guard_profile_security_fields();

drop trigger if exists profiles_touch on public.profiles;
create trigger profiles_touch before update on public.profiles
  for each row execute function public.touch_updated_at();
drop trigger if exists roles_touch on public.roles;
create trigger roles_touch before update on public.roles
  for each row execute function public.touch_updated_at();

drop trigger if exists profiles_audit on public.profiles;
create trigger profiles_audit after insert or update or delete on public.profiles
  for each row execute function public.audit_trigger();
drop trigger if exists roles_audit on public.roles;
create trigger roles_audit after insert or update or delete on public.roles
  for each row execute function public.audit_trigger();
drop trigger if exists role_permissions_audit on public.role_permissions;
create trigger role_permissions_audit after insert or update or delete on public.role_permissions
  for each row execute function public.audit_trigger();
drop trigger if exists user_permissions_audit on public.user_permissions;
create trigger user_permissions_audit after insert or update or delete on public.user_permissions
  for each row execute function public.audit_trigger();

-- ---------- new auth user -> profile ---------------------------------
-- Profiles are created by the admin-users edge function (service role).
-- This trigger is a safety net for users created in the Supabase dashboard:
-- they start inactive with no role until a super admin activates them.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, email, full_name, status)
  values (new.id, new.email,
          coalesce(new.raw_user_meta_data->>'full_name', ''),
          'pending')
  on conflict (id) do nothing;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------- login + self-service RPCs --------------------------------
create or replace function public.record_login()
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then return; end if;
  update public.profiles set last_login_at = now() where id = auth.uid();
  insert into public.audit_logs(user_id, action, table_name, record_id)
  values (auth.uid(), 'login', 'profiles', auth.uid()::text);
end $$;

create or replace function public.update_my_preferences(p_lang text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if p_lang not in ('ar','en') then raise exception 'invalid language'; end if;
  update public.profiles set preferred_lang = p_lang where id = auth.uid();
end $$;

-- called by the client right after the user sets a new password
create or replace function public.complete_password_change()
returns void language plpgsql security definer set search_path = public as $$
begin
  update public.profiles set must_reset_password = false where id = auth.uid();
  insert into public.audit_logs(user_id, action, table_name, record_id)
  values (auth.uid(), 'password_changed', 'profiles', auth.uid()::text);
end $$;

-- client-side export logging (exports themselves still go through RLS)
create or replace function public.log_export(p_module text, p_details jsonb default '{}')
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.has_permission(p_module, 'export') then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  insert into public.audit_logs(user_id, action, table_name, details)
  values (auth.uid(), 'export', p_module, p_details);
end $$;

-- =====================================================================
-- Row-Level Security
-- =====================================================================
alter table public.modules          enable row level security;
alter table public.roles            enable row level security;
alter table public.role_permissions enable row level security;
alter table public.profiles         enable row level security;
alter table public.user_permissions enable row level security;
alter table public.audit_logs       enable row level security;

-- modules: read-only reference data for signed-in users
drop policy if exists modules_read on public.modules;
create policy modules_read on public.modules for select to authenticated using (true);

-- roles + role_permissions: readable by users/roles viewers, writable by super admin only
drop policy if exists roles_read on public.roles;
create policy roles_read on public.roles for select to authenticated
  using (public.has_permission('roles','view') or public.has_permission('users','view')
         or id = (select role_id from public.profiles where id = auth.uid()));
drop policy if exists roles_write on public.roles;
create policy roles_write on public.roles for all to authenticated
  using (public.is_super_admin()) with check (public.is_super_admin());

drop policy if exists role_perms_read on public.role_permissions;
create policy role_perms_read on public.role_permissions for select to authenticated
  using (public.has_permission('roles','view') or public.has_permission('users','view'));
drop policy if exists role_perms_write on public.role_permissions;
create policy role_perms_write on public.role_permissions for all to authenticated
  using (public.is_super_admin()) with check (public.is_super_admin());

-- profiles: own row, or users.view. Inserts/deletes only via service role.
drop policy if exists profiles_read on public.profiles;
create policy profiles_read on public.profiles for select to authenticated
  using (id = auth.uid() or public.has_permission('users','view'));
drop policy if exists profiles_update on public.profiles;
create policy profiles_update on public.profiles for update to authenticated
  using (public.has_permission('users','edit'))
  with check (public.has_permission('users','edit'));
-- (security columns are further protected by profiles_guard)

-- user_permissions: super admin manages; users.view can read
drop policy if exists user_perms_read on public.user_permissions;
create policy user_perms_read on public.user_permissions for select to authenticated
  using (public.has_permission('users','view'));
drop policy if exists user_perms_write on public.user_permissions;
create policy user_perms_write on public.user_permissions for all to authenticated
  using (public.is_super_admin() and user_id <> auth.uid())
  with check (public.is_super_admin() and user_id <> auth.uid());

-- audit logs: read-only for audit viewers; no insert/update/delete policy at all
drop policy if exists audit_read on public.audit_logs;
create policy audit_read on public.audit_logs for select to authenticated
  using (public.has_permission('audit_logs','view'));

revoke update, delete, truncate on public.audit_logs from anon, authenticated;
revoke all on function public.user_effective_permissions(uuid) from anon;
revoke all on function public.my_permissions() from anon;

-- =====================================================================
-- Default role templates (editable later in Users & Permissions)
-- =====================================================================
insert into public.roles (key, name_ar, name_en, description, is_system) values
  ('rider',       'مندوب توصيل',     'Rider / Delivery Driver', 'Sees only their own records', true),
  ('accountant',  'محاسب',           'Accountant',              'Financial management',        true),
  ('operations',  'مدير العمليات',   'Operations Manager',      'Riders and delivery operations', true),
  ('hr',          'مدير الموارد البشرية', 'HR Manager',         'Employees, contracts, attendance', true)
on conflict (key) do nothing;

-- helper to seed (module, actions[]) for a role key
create or replace function public._seed_role(p_role text, p_module text, p_actions public.permission_action[])
returns void language sql as $$
  insert into public.role_permissions(role_id, module_key, action)
  select r.id, p_module, a from public.roles r, unnest(p_actions) a
   where r.key = p_role
  on conflict do nothing;
$$;

-- Rider: self-service only. Row filters on rider tables restrict to own data,
-- so riders get NO module permissions here; their own rows are exposed by
-- "own record" RLS clauses instead.

-- Accountant
select public._seed_role('accountant','dashboard',      '{view}');
select public._seed_role('accountant','income',         '{view,create,edit,export}');
select public._seed_role('accountant','expenses',       '{view,create,edit,export}');
select public._seed_role('accountant','advances',       '{view,create,edit,export}');
select public._seed_role('accountant','payroll',        '{view,create,edit,export}');
select public._seed_role('accountant','finance_reports','{view,export}');
select public._seed_role('accountant','riders',         '{view}');
select public._seed_role('accountant','employees',      '{view}');

-- Operations manager
select public._seed_role('operations','dashboard',   '{view}');
select public._seed_role('operations','riders',      '{view,create,edit,export}');
select public._seed_role('operations','orders',      '{view,create,edit,export}');
select public._seed_role('operations','performance', '{view,export}');
select public._seed_role('operations','cities',      '{view}');
select public._seed_role('operations','platforms',   '{view}');
select public._seed_role('operations','ops_reports', '{view,export}');
select public._seed_role('operations','payroll',     '{view}');
select public._seed_role('operations','vehicles',    '{view}');

-- HR manager
select public._seed_role('hr','dashboard',  '{view}');
select public._seed_role('hr','employees',  '{view,create,edit,export}');
select public._seed_role('hr','attendance', '{view,create,edit,approve,export}');
select public._seed_role('hr','contracts',  '{view,create,edit,export}');
select public._seed_role('hr','leave',      '{view,create,edit,approve,export}');
select public._seed_role('hr','hr_reports', '{view,export}');

drop function public._seed_role(text, text, public.permission_action[]);

-- backfill: logins created before this migration get a (pending) profile
insert into public.profiles (id, email, full_name, status)
select u.id, u.email, coalesce(u.raw_user_meta_data->>'full_name', ''), 'pending'
  from auth.users u
 where not exists (select 1 from public.profiles p where p.id = u.id);
