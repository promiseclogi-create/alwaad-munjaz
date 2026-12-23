-- =====================================================================
-- Phase 4: salary systems (data-driven, no policy in code) and monthly payroll
-- =====================================================================
-- A salary system is the company's own table: number of orders -> amount.
-- Some systems have distance bands (average distance per order in the month);
-- each band has its own table. Nothing about the rates is hardcoded: the
-- tables are loaded from the company's files and can be replaced.

create table if not exists public.salary_systems (
  id             uuid primary key default gen_random_uuid(),
  code           text not null unique,
  name_ar        text not null,
  name_en        text not null,
  uses_distance  boolean not null default false,
  -- orders above the last row: 'last_step' continues the last row's per-order step,
  -- 'cap' pays the last row's amount, 'none' refuses to calculate
  overflow_rule  text not null default 'last_step' check (overflow_rule in ('last_step','cap','none')),
  is_active      boolean not null default true,
  notes          text,
  source_file    text,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

create table if not exists public.salary_bands (
  id            uuid primary key default gen_random_uuid(),
  system_id     uuid not null references public.salary_systems(id) on delete cascade,
  sort_order    int  not null default 0,
  name_ar       text not null,
  name_en       text not null,
  -- distance range in km; null = open end. Rule: min_km <= d < max_km,
  -- unless max_inclusive (then d <= max_km).
  min_km        numeric(6,2),
  max_km        numeric(6,2),
  max_inclusive boolean not null default false,
  unique (system_id, sort_order)
);

create table if not exists public.salary_table_rows (
  band_id uuid not null references public.salary_bands(id) on delete cascade,
  orders  int  not null check (orders > 0),
  amount  numeric(12,2) not null check (amount >= 0),
  primary key (band_id, orders)
);

-- which system a rider is paid under, with history
create table if not exists public.rider_salary_assignments (
  id             uuid primary key default gen_random_uuid(),
  rider_id       uuid not null references public.riders(id) on delete cascade,
  system_id      uuid not null references public.salary_systems(id),
  effective_from date not null,
  effective_to   date,
  created_at     timestamptz not null default now(),
  created_by     uuid default auth.uid() references auth.users(id),
  check (effective_to is null or effective_to >= effective_from)
);
create index if not exists rsa_rider_idx on public.rider_salary_assignments(rider_id, effective_from);

create table if not exists public.payroll_periods (
  id           uuid primary key default gen_random_uuid(),
  month        date not null unique check (extract(day from month) = 1),
  status       text not null default 'draft' check (status in ('draft','calculated','approved','paid')),
  notes        text,
  created_by   uuid default auth.uid() references auth.users(id),
  created_at   timestamptz not null default now(),
  calculated_at timestamptz,
  approved_by  uuid references auth.users(id),
  approved_at  timestamptz,
  updated_at   timestamptz not null default now()
);

create table if not exists public.payroll_lines (
  id              uuid primary key default gen_random_uuid(),
  period_id       uuid not null references public.payroll_periods(id) on delete cascade,
  rider_id        uuid not null references public.riders(id),
  system_id       uuid references public.salary_systems(id),
  band_id         uuid references public.salary_bands(id),
  orders          int not null default 0,
  avg_distance_km numeric(6,2),        -- entered each month for distance systems
  base_amount     numeric(12,2),       -- from the salary table; null = could not calculate
  additions       numeric(12,2) not null default 0 check (additions >= 0),
  deductions      numeric(12,2) not null default 0 check (deductions >= 0),
  net_amount      numeric(12,2) generated always as (coalesce(base_amount,0) + additions - deductions) stored,
  issue           text,                -- why base_amount is missing (no_system, no_distance, ...)
  notes           text,
  updated_at      timestamptz not null default now(),
  unique (period_id, rider_id)
);
create index if not exists payroll_lines_rider_idx on public.payroll_lines(rider_id);

-- ---------------------------------------------------------------------
-- Salary from a table (pure lookup, no rates in code)
-- ---------------------------------------------------------------------
create or replace function public.salary_band_for(p_system uuid, p_km numeric)
returns uuid language sql stable security invoker set search_path = public as $$
  select b.id from public.salary_bands b
   where b.system_id = p_system
     and (not (select uses_distance from public.salary_systems where id = p_system)
          or (p_km is not null
              and (b.min_km is null or p_km >= b.min_km)
              and (b.max_km is null or p_km < b.max_km or (b.max_inclusive and p_km = b.max_km))))
   order by b.sort_order
   limit 1;
$$;

create or replace function public.salary_amount(p_band uuid, p_orders int)
returns numeric language plpgsql stable security invoker set search_path = public as $$
declare v numeric; last_o int; last_a numeric; prev_a numeric; rule text;
begin
  if p_orders is null or p_orders <= 0 then return 0; end if;
  select amount into v from public.salary_table_rows where band_id = p_band and orders = p_orders;
  if found then return v; end if;
  select s.overflow_rule into rule from public.salary_bands b join public.salary_systems s on s.id = b.system_id where b.id = p_band;
  select orders, amount into last_o, last_a from public.salary_table_rows where band_id = p_band order by orders desc limit 1;
  if last_o is null or p_orders < last_o then return null; end if;   -- gap inside the table
  if rule = 'cap' then return last_a; end if;
  if rule = 'none' then return null; end if;
  select amount into prev_a from public.salary_table_rows where band_id = p_band and orders = last_o - 1;
  return last_a + (p_orders - last_o) * coalesce(last_a - prev_a, 0);
end $$;

-- ---------------------------------------------------------------------
-- Calculate a month: orders from rider_performance, system from assignments,
-- distance as entered on the line. Approved/paid months cannot be recalculated.
-- ---------------------------------------------------------------------
create or replace function public.calculate_payroll(p_period uuid)
returns jsonb language plpgsql security invoker set search_path = public as $$
declare per public.payroll_periods%rowtype; m_end date; r record; sys public.salary_systems%rowtype;
        band uuid; amt numeric; iss text; n int := 0; n_bad int := 0; km numeric;
begin
  if not public.has_permission('payroll','create') then
    raise exception 'Not allowed to calculate payroll' using errcode = '42501';
  end if;
  select * into per from public.payroll_periods where id = p_period for update;
  if not found then raise exception 'Payroll month not found'; end if;
  if per.status in ('approved','paid') then raise exception 'This month is approved and locked'; end if;
  m_end := (per.month + interval '1 month - 1 day')::date;

  for r in
    select rd.id as rider_id,
           coalesce((select sum(p.orders_completed) from public.rider_performance p
                      where p.rider_id = rd.id and p.work_date between per.month and m_end), 0)::int as orders,
           (select a.system_id from public.rider_salary_assignments a
             where a.rider_id = rd.id and a.effective_from <= m_end and (a.effective_to is null or a.effective_to >= per.month)
             order by a.effective_from desc limit 1) as system_id
      from public.riders rd
     where rd.employment_status in ('active','suspended')
        or exists (select 1 from public.rider_performance p where p.rider_id = rd.id and p.work_date between per.month and m_end)
  loop
    insert into public.payroll_lines (period_id, rider_id) values (p_period, r.rider_id)
      on conflict (period_id, rider_id) do nothing;
    select avg_distance_km into km from public.payroll_lines where period_id = p_period and rider_id = r.rider_id;
    band := null; amt := null; iss := null;
    if r.system_id is null then iss := 'no_system';
    else
      select * into sys from public.salary_systems where id = r.system_id;
      if sys.uses_distance and km is null then iss := 'no_distance';
      else
        band := public.salary_band_for(r.system_id, km);
        if band is null then iss := 'no_band';
        else
          amt := public.salary_amount(band, r.orders);
          if amt is null then iss := 'outside_table'; end if;
        end if;
      end if;
    end if;
    update public.payroll_lines set system_id = r.system_id, band_id = band, orders = r.orders,
           base_amount = amt, issue = iss
     where period_id = p_period and rider_id = r.rider_id;
    n := n + 1; if iss is not null then n_bad := n_bad + 1; end if;
  end loop;

  update public.payroll_periods set status = 'calculated', calculated_at = now() where id = p_period;
  return jsonb_build_object('lines', n, 'issues', n_bad);
end $$;

-- approve (the checks live in payroll_period_guard so they also hold for direct updates)
create or replace function public.approve_payroll(p_period uuid)
returns void language plpgsql security invoker set search_path = public as $$
begin
  update public.payroll_periods set status = 'approved' where id = p_period;
  if not found then raise exception 'Payroll month not found'; end if;
end $$;

-- lines of an approved/paid month are locked; changing a line of a calculated
-- month sends the month back to draft, so it must be recalculated before approval
create or replace function public.payroll_line_guard()
returns trigger language plpgsql as $$
declare st text; pid uuid := coalesce(new.period_id, old.period_id);
begin
  select status into st from public.payroll_periods where id = pid;
  if st in ('approved','paid') then raise exception 'This payroll month is approved and locked'; end if;
  if st = 'calculated' and tg_op = 'UPDATE' and
     (new.avg_distance_km is distinct from old.avg_distance_km or new.additions <> old.additions or new.deductions <> old.deductions) then
    update public.payroll_periods set status = 'draft' where id = pid;
  end if;
  return coalesce(new, old);
end $$;
drop trigger if exists payroll_lines_guard on public.payroll_lines;
create trigger payroll_lines_guard before insert or update or delete on public.payroll_lines
  for each row execute function public.payroll_line_guard();

-- allowed status changes: draft->calculated, calculated->draft,
-- calculated->approved (approver, no unresolved lines), approved->paid (approver)
create or replace function public.payroll_period_guard()
returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    if old.status in ('approved','paid') then raise exception 'An approved payroll month cannot be deleted'; end if;
    return old;
  end if;
  if old.status in ('approved','paid') and (new.month <> old.month or new.approved_by is distinct from old.approved_by
                                            or new.approved_at is distinct from old.approved_at) then
    raise exception 'This payroll month is approved and locked';
  end if;
  if new.status is distinct from old.status then
    if (old.status, new.status) in (('draft','calculated'), ('calculated','draft')) then
      null;
    elsif old.status = 'calculated' and new.status = 'approved' then
      if not public.has_permission('payroll','approve') then raise exception 'Not allowed to approve payroll' using errcode = '42501'; end if;
      if exists (select 1 from public.payroll_lines where period_id = new.id and issue is not null) then
        raise exception 'Some riders could not be calculated. Fix them before approving.';
      end if;
      new.approved_by := auth.uid(); new.approved_at := now();
    elsif old.status = 'approved' and new.status = 'paid' then
      if not public.has_permission('payroll','approve') then raise exception 'Not allowed to mark payroll as paid' using errcode = '42501'; end if;
    else
      raise exception 'Payroll status cannot change from % to %', old.status, new.status;
    end if;
  end if;
  return new;
end $$;
drop trigger if exists payroll_periods_guard on public.payroll_periods;
create trigger payroll_periods_guard before update or delete on public.payroll_periods
  for each row execute function public.payroll_period_guard();

-- touch + audit
do $$
declare t text;
begin
  foreach t in array array['salary_systems','payroll_periods','payroll_lines'] loop
    execute format('drop trigger if exists %1$s_touch on public.%1$s', t);
    execute format('create trigger %1$s_touch before update on public.%1$s for each row execute function public.touch_updated_at()', t);
  end loop;
  foreach t in array array['salary_systems','salary_bands','rider_salary_assignments','payroll_periods','payroll_lines'] loop
    execute format('drop trigger if exists %1$s_audit on public.%1$s', t);
    execute format('create trigger %1$s_audit after insert or update or delete on public.%1$s for each row execute function public.audit_trigger()', t);
  end loop;
end $$;
-- (salary_table_rows are bulk data; changes to them are audited through their system)

-- ---------------------------------------------------------------------
-- RLS: payroll module. Riders see only their own lines of approved months.
-- ---------------------------------------------------------------------
alter table public.salary_systems           enable row level security;
alter table public.salary_bands             enable row level security;
alter table public.salary_table_rows        enable row level security;
alter table public.rider_salary_assignments enable row level security;
alter table public.payroll_periods          enable row level security;
alter table public.payroll_lines            enable row level security;

do $$
declare t text;
begin
  foreach t in array array['salary_systems','salary_bands','salary_table_rows','rider_salary_assignments','payroll_periods','payroll_lines'] loop
    execute format('drop policy if exists %1$s_sel on public.%1$s', t);
    execute format('drop policy if exists %1$s_ins on public.%1$s', t);
    execute format('drop policy if exists %1$s_upd on public.%1$s', t);
    execute format('drop policy if exists %1$s_del on public.%1$s', t);
    execute format('create policy %1$s_sel on public.%1$s for select to authenticated using (public.has_permission(''payroll'',''view''))', t);
    execute format('create policy %1$s_ins on public.%1$s for insert to authenticated with check (public.has_permission(''payroll'',''create''))', t);
    execute format('create policy %1$s_upd on public.%1$s for update to authenticated using (public.has_permission(''payroll'',''edit'')) with check (public.has_permission(''payroll'',''edit''))', t);
    execute format('create policy %1$s_del on public.%1$s for delete to authenticated using (public.has_permission(''payroll'',''delete''))', t);
  end loop;
end $$;
-- calculation inserts/updates lines and sets status with create permission
drop policy if exists payroll_lines_upd on public.payroll_lines;
create policy payroll_lines_upd on public.payroll_lines for update to authenticated
  using (public.has_permission('payroll','create') or public.has_permission('payroll','edit'))
  with check (public.has_permission('payroll','create') or public.has_permission('payroll','edit'));
drop policy if exists payroll_periods_upd on public.payroll_periods;
create policy payroll_periods_upd on public.payroll_periods for update to authenticated
  using (public.has_permission('payroll','create') or public.has_permission('payroll','edit') or public.has_permission('payroll','approve'))
  with check (public.has_permission('payroll','create') or public.has_permission('payroll','edit') or public.has_permission('payroll','approve'));
-- riders: own lines of approved months (helpers avoid policy recursion)
create or replace function public.payroll_period_released(p_period uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.payroll_periods where id = p_period and status in ('approved','paid'));
$$;
create or replace function public.payroll_period_has_my_line(p_period uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.payroll_lines l join public.riders r on r.id = l.rider_id
                  where l.period_id = p_period and r.profile_id = auth.uid());
$$;
revoke all on function public.payroll_period_released(uuid), public.payroll_period_has_my_line(uuid) from public;
grant execute on function public.payroll_period_released(uuid), public.payroll_period_has_my_line(uuid) to authenticated;

drop policy if exists payroll_lines_own on public.payroll_lines;
create policy payroll_lines_own on public.payroll_lines for select to authenticated
  using (exists (select 1 from public.riders r where r.id = rider_id and r.profile_id = auth.uid())
         and public.payroll_period_released(period_id));
drop policy if exists payroll_periods_own on public.payroll_periods;
create policy payroll_periods_own on public.payroll_periods for select to authenticated
  using (status in ('approved','paid') and public.payroll_period_has_my_line(id));

grant select, insert, update, delete on public.salary_systems, public.salary_bands, public.salary_table_rows,
  public.rider_salary_assignments, public.payroll_periods, public.payroll_lines to authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant all on public.salary_systems, public.salary_bands, public.salary_table_rows,
      public.rider_salary_assignments, public.payroll_periods, public.payroll_lines to service_role;
  end if;
end $$;
revoke all on function public.calculate_payroll(uuid) from public;
revoke all on function public.approve_payroll(uuid) from public;
grant execute on function public.salary_band_for(uuid, numeric), public.salary_amount(uuid, int),
  public.calculate_payroll(uuid), public.approve_payroll(uuid) to authenticated;
