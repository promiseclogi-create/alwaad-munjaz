-- =====================================================================
-- Phase 3b: daily import from two separate files (orders file + actual
-- hours file) that are merged per rider and day.
-- =====================================================================

-- A day can now exist with only orders or only hours imported so far.
-- NULL means "not imported yet", which is different from 0.
alter table public.rider_performance alter column orders_completed drop not null;
alter table public.rider_performance alter column orders_completed drop default;
alter table public.rider_performance alter column orders_cancelled drop not null;
alter table public.rider_performance alter column orders_cancelled drop default;

-- Merge imported rows into rider_performance.
--   p_kind: 'orders' (fills order columns), 'hours' (fills hour columns) or 'combined'.
--   New day            -> inserted.
--   Column still empty -> filled.
--   Same value         -> left as is.
--   Different value    -> NOT changed (reported as a conflict) unless p_replace,
--                         which needs Delivery Orders edit permission.
create or replace function public.import_performance(
  p_kind text, p_platform uuid, p_import uuid, p_rows jsonb, p_replace boolean default false)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  r record; cur public.rider_performance%rowtype;
  v_ord boolean := p_kind in ('orders','combined');
  v_hrs boolean := p_kind in ('hours','combined');
  n_new int := 0; n_fill int := 0; n_same int := 0; n_conf int := 0; n_repl int := 0;
  conflicts jsonb := '[]'::jsonb; dif boolean; changed boolean;
begin
  if not (public.has_permission('data_import','create') and public.has_permission('orders','create')) then
    raise exception 'Not allowed to import performance data' using errcode = '42501';
  end if;
  if p_replace and not public.has_permission('orders','edit') then
    raise exception 'Replacing imported values needs Delivery Orders edit permission' using errcode = '42501';
  end if;
  if p_kind not in ('orders','hours','combined') then
    raise exception 'Unknown import kind %', p_kind;
  end if;

  for r in select * from jsonb_to_recordset(p_rows) as x(
      rider_id uuid, work_date date, orders_completed int, orders_cancelled int,
      working_hours numeric, actual_hours numeric)
  loop
    select * into cur from public.rider_performance
     where rider_id = r.rider_id and platform_id = p_platform and work_date = r.work_date
     for update;

    if not found then
      insert into public.rider_performance
        (rider_id, platform_id, work_date, orders_completed, orders_cancelled, working_hours, actual_hours, import_id)
      values (r.rider_id, p_platform, r.work_date,
        case when v_ord then r.orders_completed end, case when v_ord then r.orders_cancelled end,
        case when v_hrs then r.working_hours end,    case when v_hrs then r.actual_hours end, p_import);
      n_new := n_new + 1;
      continue;
    end if;

    -- a conflict = both sides have a value and they differ
    dif := (v_ord and ((cur.orders_completed is not null and r.orders_completed is not null and cur.orders_completed <> r.orders_completed)
                    or (cur.orders_cancelled is not null and r.orders_cancelled is not null and cur.orders_cancelled <> r.orders_cancelled)))
        or (v_hrs and ((cur.actual_hours  is not null and r.actual_hours  is not null and cur.actual_hours  <> r.actual_hours)
                    or (cur.working_hours is not null and r.working_hours is not null and cur.working_hours <> r.working_hours)));
    -- something to fill = the day has no value yet and the file has one
    changed := (v_ord and ((cur.orders_completed is null and r.orders_completed is not null)
                        or (cur.orders_cancelled is null and r.orders_cancelled is not null)))
            or (v_hrs and ((cur.actual_hours  is null and r.actual_hours  is not null)
                        or (cur.working_hours is null and r.working_hours is not null)));

    if dif and not p_replace then
      n_conf := n_conf + 1;
      if jsonb_array_length(conflicts) < 500 then
        conflicts := conflicts || jsonb_build_object('rider_id', r.rider_id, 'work_date', r.work_date,
          'old', jsonb_build_object('orders_completed', cur.orders_completed, 'orders_cancelled', cur.orders_cancelled,
                                    'actual_hours', cur.actual_hours, 'working_hours', cur.working_hours),
          'new', jsonb_build_object('orders_completed', r.orders_completed, 'orders_cancelled', r.orders_cancelled,
                                    'actual_hours', r.actual_hours, 'working_hours', r.working_hours));
      end if;
      continue;
    end if;
    if not dif and not changed then
      n_same := n_same + 1;
      continue;
    end if;

    update public.rider_performance set
      orders_completed = case when v_ord then coalesce(r.orders_completed, cur.orders_completed) else cur.orders_completed end,
      orders_cancelled = case when v_ord then coalesce(r.orders_cancelled, cur.orders_cancelled) else cur.orders_cancelled end,
      actual_hours     = case when v_hrs then coalesce(r.actual_hours,  cur.actual_hours)  else cur.actual_hours  end,
      working_hours    = case when v_hrs then coalesce(r.working_hours, cur.working_hours) else cur.working_hours end
     where id = cur.id;
    if dif then n_repl := n_repl + 1; else n_fill := n_fill + 1; end if;
  end loop;

  return jsonb_build_object('inserted', n_new, 'filled', n_fill, 'unchanged', n_same,
                            'conflicts', n_conf, 'replaced', n_repl, 'conflict_rows', conflicts);
end $$;

revoke all on function public.import_performance(text, uuid, uuid, jsonb, boolean) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function public.import_performance(text, uuid, uuid, jsonb, boolean) from anon;
  end if;
end $$;
grant execute on function public.import_performance(text, uuid, uuid, jsonb, boolean) to authenticated;

-- Latest day that has orders / hours, so the daily routine shows what is missing.
create or replace function public.performance_coverage(p_platform uuid default null)
returns table (last_orders_date date, last_hours_date date)
language sql stable security invoker set search_path = public as $$
  select max(work_date) filter (where orders_completed is not null),
         max(work_date) filter (where actual_hours is not null or working_hours is not null)
    from public.rider_performance
   where p_platform is null or platform_id = p_platform;
$$;
grant execute on function public.performance_coverage(uuid) to authenticated;

-- ---------------------------------------------------------------------
-- "Worked" = the rider had orders or hours that day. A row that only says
-- 0 orders / 0 hours does not count, so averages are per rider who actually
-- worked that day (rider-days), never per all riders.
-- ---------------------------------------------------------------------
create or replace function public.performance_by_rider(
  p_from date, p_to date, p_city uuid default null, p_platform uuid default null)
returns table (
  rider_id uuid, rider_code text, full_name text, full_name_ar text,
  city_id uuid, city_ar text, city_en text,
  days_worked bigint, orders_completed bigint, orders_cancelled bigint,
  working_hours numeric, actual_hours numeric)
language sql stable security invoker set search_path = public as $$
  select r.id, r.rider_code, r.full_name, r.full_name_ar,
         c.id, c.name_ar, c.name_en,
         count(p.id) filter (where coalesce(p.orders_completed,0) > 0 or coalesce(p.actual_hours,0) > 0 or coalesce(p.working_hours,0) > 0),
         coalesce(sum(p.orders_completed),0), coalesce(sum(p.orders_cancelled),0),
         coalesce(sum(p.working_hours),0), coalesce(sum(p.actual_hours),0)
    from public.rider_performance p
    join public.riders r on r.id = p.rider_id
    left join public.cities c on c.id = p.city_id
   where p.work_date between p_from and p_to
     and (p_city is null or p.city_id = p_city)
     and (p_platform is null or p.platform_id = p_platform)
   group by r.id, r.rider_code, r.full_name, r.full_name_ar, c.id, c.name_ar, c.name_en
   order by 10 desc;
$$;

create or replace function public.performance_daily(
  p_from date, p_to date, p_city uuid default null, p_platform uuid default null)
returns table (work_date date, active_riders bigint, orders_completed bigint,
               orders_cancelled bigint, working_hours numeric, actual_hours numeric)
language sql stable security invoker set search_path = public as $$
  select p.work_date,
         count(distinct p.rider_id) filter (where coalesce(p.orders_completed,0) > 0 or coalesce(p.actual_hours,0) > 0 or coalesce(p.working_hours,0) > 0),
         coalesce(sum(p.orders_completed),0), coalesce(sum(p.orders_cancelled),0),
         coalesce(sum(p.working_hours),0), coalesce(sum(p.actual_hours),0)
    from public.rider_performance p
   where p.work_date between p_from and p_to
     and (p_city is null or p.city_id = p_city)
     and (p_platform is null or p.platform_id = p_platform)
   group by p.work_date
   order by p.work_date;
$$;
