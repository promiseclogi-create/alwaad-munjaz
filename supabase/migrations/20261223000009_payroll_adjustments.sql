-- =====================================================================
-- Phase 4b: bonuses/deductions per rider, deduction exemptions per salary
-- system, monthly payroll file (orders override), table caps
-- =====================================================================

-- deduction categories a salary system never pays (e.g. company covers car rent and fuel)
alter table public.salary_systems add column if not exists exempt_categories text[] not null default '{}';

alter table public.payroll_lines add column if not exists orders_override int check (orders_override is null or orders_override >= 0);
alter table public.payroll_lines add column if not exists daily_orders int;   -- total from daily imports, for comparison
alter table public.payroll_lines add column if not exists warning text;       -- informational, does not block approval

create table if not exists public.payroll_adjustments (
  id         uuid primary key default gen_random_uuid(),
  line_id    uuid not null references public.payroll_lines(id) on delete cascade,
  kind       text not null check (kind in ('bonus','deduction')),
  category   text not null,            -- bonus, car_rent, fuel, or the file's column name
  label      text,
  amount     numeric(12,2) not null check (amount > 0),
  source     text not null default 'manual' check (source in ('manual','file')),
  waived     boolean not null default false,  -- deduction not charged because the rider's system is exempt
  created_by uuid default auth.uid() references auth.users(id),
  created_at timestamptz not null default now()
);
create index if not exists payroll_adj_line_idx on public.payroll_adjustments(line_id);

-- additions / deductions on the line are always the sum of its adjustments
create or replace function public.recompute_payroll_line(p_line uuid)
returns void language plpgsql security invoker set search_path = public as $$
declare ex text[];
begin
  select coalesce(s.exempt_categories, '{}') into ex
    from public.payroll_lines l left join public.salary_systems s on s.id = l.system_id where l.id = p_line;
  update public.payroll_adjustments set waived = (kind = 'deduction' and category = any(coalesce(ex, '{}')))
   where line_id = p_line and waived is distinct from (kind = 'deduction' and category = any(coalesce(ex, '{}')));
  update public.payroll_lines l set
    additions  = coalesce((select sum(amount) from public.payroll_adjustments a where a.line_id = l.id and a.kind = 'bonus'), 0),
    deductions = coalesce((select sum(amount) from public.payroll_adjustments a where a.line_id = l.id and a.kind = 'deduction' and not a.waived), 0)
   where l.id = p_line
     and (l.additions, l.deductions) is distinct from (
       coalesce((select sum(amount) from public.payroll_adjustments a where a.line_id = l.id and a.kind = 'bonus'), 0),
       coalesce((select sum(amount) from public.payroll_adjustments a where a.line_id = l.id and a.kind = 'deduction' and not a.waived), 0));
end $$;

create or replace function public.payroll_adjustment_changed()
returns trigger language plpgsql as $$
declare st text;
begin
  select p.status into st from public.payroll_lines l join public.payroll_periods p on p.id = l.period_id
   where l.id = coalesce(new.line_id, old.line_id);
  if st in ('approved','paid') then raise exception 'This payroll month is approved and locked'; end if;
  if tg_op <> 'INSERT' and pg_trigger_depth() = 1 then perform public.recompute_payroll_line(old.line_id); end if;
  if tg_op <> 'DELETE' and pg_trigger_depth() = 1 then perform public.recompute_payroll_line(new.line_id); end if;
  return null;
end $$;
drop trigger if exists payroll_adj_changed on public.payroll_adjustments;
create trigger payroll_adj_changed after insert or update or delete on public.payroll_adjustments
  for each row execute function public.payroll_adjustment_changed();
drop trigger if exists payroll_adjustments_audit on public.payroll_adjustments;
create trigger payroll_adjustments_audit after insert or update or delete on public.payroll_adjustments
  for each row execute function public.audit_trigger();

-- an uploaded orders figure also sends a calculated month back to draft
create or replace function public.payroll_line_guard()
returns trigger language plpgsql as $$
declare st text; pid uuid := coalesce(new.period_id, old.period_id);
begin
  select status into st from public.payroll_periods where id = pid;
  if st in ('approved','paid') then raise exception 'This payroll month is approved and locked'; end if;
  if st = 'calculated' and tg_op = 'UPDATE' and
     (new.avg_distance_km is distinct from old.avg_distance_km or new.additions <> old.additions
      or new.deductions <> old.deductions or new.orders_override is distinct from old.orders_override) then
    update public.payroll_periods set status = 'draft' where id = pid;
  end if;
  return coalesce(new, old);
end $$;

alter table public.payroll_adjustments enable row level security;
drop policy if exists payroll_adjustments_sel on public.payroll_adjustments;
drop policy if exists payroll_adjustments_ins on public.payroll_adjustments;
drop policy if exists payroll_adjustments_upd on public.payroll_adjustments;
drop policy if exists payroll_adjustments_del on public.payroll_adjustments;
drop policy if exists payroll_adjustments_own on public.payroll_adjustments;
create policy payroll_adjustments_sel on public.payroll_adjustments for select to authenticated using (public.has_permission('payroll','view'));
create policy payroll_adjustments_ins on public.payroll_adjustments for insert to authenticated
  with check (public.has_permission('payroll','create') or public.has_permission('payroll','edit'));
create policy payroll_adjustments_upd on public.payroll_adjustments for update to authenticated
  using (public.has_permission('payroll','edit')) with check (public.has_permission('payroll','edit'));
create policy payroll_adjustments_del on public.payroll_adjustments for delete to authenticated
  using (public.has_permission('payroll','create') or public.has_permission('payroll','edit'));
create policy payroll_adjustments_own on public.payroll_adjustments for select to authenticated
  using (exists (select 1 from public.payroll_lines l join public.riders r on r.id = l.rider_id
                  where l.id = line_id and r.profile_id = auth.uid() and public.payroll_period_released(l.period_id)));
grant select, insert, update, delete on public.payroll_adjustments to authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then grant all on public.payroll_adjustments to service_role; end if;
end $$;

-- line update policy also needed by uploads (create permission)
drop policy if exists payroll_lines_ins on public.payroll_lines;
create policy payroll_lines_ins on public.payroll_lines for insert to authenticated
  with check (public.has_permission('payroll','create'));

-- ---------------------------------------------------------------------
-- Calculation: uploaded orders win over the daily total; caps are warnings
-- ---------------------------------------------------------------------
create or replace function public.calculate_payroll(p_period uuid)
returns jsonb language plpgsql security invoker set search_path = public as $$
declare per public.payroll_periods%rowtype; m_end date; r record; sys public.salary_systems%rowtype;
        band uuid; amt numeric; iss text; warn text; n int := 0; n_bad int := 0; km numeric; ovr int; ord int; last_o int;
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
                      where p.rider_id = rd.id and p.work_date between per.month and m_end), 0)::int as daily,
           (select a.system_id from public.rider_salary_assignments a
             where a.rider_id = rd.id and a.effective_from <= m_end and (a.effective_to is null or a.effective_to >= per.month)
             order by a.effective_from desc limit 1) as system_id
      from public.riders rd
     where rd.employment_status in ('active','suspended')
        or exists (select 1 from public.rider_performance p where p.rider_id = rd.id and p.work_date between per.month and m_end)
        or exists (select 1 from public.payroll_lines l where l.rider_id = rd.id and l.period_id = p_period)
  loop
    insert into public.payroll_lines (period_id, rider_id) values (p_period, r.rider_id)
      on conflict (period_id, rider_id) do nothing;
    select avg_distance_km, orders_override into km, ovr from public.payroll_lines where period_id = p_period and rider_id = r.rider_id;
    ord := coalesce(ovr, r.daily);
    band := null; amt := null; iss := null; warn := null;
    if r.system_id is null then iss := 'no_system';
    else
      select * into sys from public.salary_systems where id = r.system_id;
      if sys.uses_distance and km is null then iss := 'no_distance';
      else
        band := public.salary_band_for(r.system_id, km);
        if band is null then iss := 'no_band';
        else
          amt := public.salary_amount(band, ord);
          if amt is null then iss := 'outside_table';
          else
            select max(orders) into last_o from public.salary_table_rows where band_id = band;
            if ord > last_o then warn := case sys.overflow_rule when 'cap' then 'capped' else 'extended' end; end if;
          end if;
        end if;
      end if;
    end if;
    if ovr is not null and ovr <> r.daily then warn := coalesce(warn || ',', '') || 'orders_differ'; end if;
    update public.payroll_lines set system_id = r.system_id, band_id = band, orders = ord, daily_orders = r.daily,
           base_amount = amt, issue = iss, warning = warn
     where period_id = p_period and rider_id = r.rider_id;
    perform public.recompute_payroll_line((select id from public.payroll_lines where period_id = p_period and rider_id = r.rider_id));
    n := n + 1; if iss is not null then n_bad := n_bad + 1; end if;
  end loop;

  update public.payroll_periods set status = 'calculated', calculated_at = now() where id = p_period;
  return jsonb_build_object('lines', n, 'issues', n_bad);
end $$;
grant execute on function public.recompute_payroll_line(uuid) to authenticated;
