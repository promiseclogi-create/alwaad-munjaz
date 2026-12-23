-- =====================================================================
-- 11: a rider's first salary system also covers the months before it was
--     set (so a system picked "from December" still pays November).
--     Later changes keep their "applies from" month.
-- =====================================================================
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
           coalesce(
             (select a.system_id from public.rider_salary_assignments a
               where a.rider_id = rd.id and a.effective_from <= m_end and (a.effective_to is null or a.effective_to >= per.month)
               order by a.effective_from desc limit 1),
             -- before a rider's first assignment, his first system applies
             (select a.system_id from public.rider_salary_assignments a
               where a.rider_id = rd.id and a.effective_from > m_end
                 and not exists (select 1 from public.rider_salary_assignments e where e.rider_id = rd.id and e.effective_from <= m_end)
               order by a.effective_from asc limit 1)) as system_id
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
