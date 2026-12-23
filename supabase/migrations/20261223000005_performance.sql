-- =====================================================================
-- Phase 3: rider performance (orders + working hours) and analytics
-- =====================================================================

-- HungerStation is the platform the company currently works with.
insert into public.delivery_platforms (code, name_ar, name_en)
values ('hungerstation', 'هنقرستيشن', 'HungerStation')
on conflict (code) do nothing;

-- One row per rider, platform and working day.
create table if not exists public.rider_performance (
  id               uuid primary key default gen_random_uuid(),
  rider_id         uuid not null references public.riders(id) on delete cascade,
  platform_id      uuid not null references public.delivery_platforms(id),
  work_date        date not null,
  city_id          uuid references public.cities(id) on delete set null, -- city at the time
  orders_completed int  not null default 0 check (orders_completed >= 0),
  orders_cancelled int  not null default 0 check (orders_cancelled >= 0),
  working_hours    numeric(6,2) check (working_hours is null or (working_hours >= 0 and working_hours <= 24)),
  actual_hours     numeric(6,2) check (actual_hours  is null or (actual_hours  >= 0 and actual_hours  <= 24)),
  import_id        uuid references public.import_history(id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (rider_id, platform_id, work_date)
);
create index if not exists rider_perf_date_idx  on public.rider_performance(work_date);
create index if not exists rider_perf_city_idx  on public.rider_performance(city_id, work_date);
create index if not exists rider_perf_rider_idx on public.rider_performance(rider_id, work_date);

-- default the city snapshot to the rider's current city
create or replace function public.rider_perf_default_city()
returns trigger language plpgsql as $$
begin
  if new.city_id is null then
    select city_id into new.city_id from public.riders where id = new.rider_id;
  end if;
  return new;
end $$;
drop trigger if exists rider_perf_city on public.rider_performance;
create trigger rider_perf_city before insert on public.rider_performance
  for each row execute function public.rider_perf_default_city();
drop trigger if exists rider_perf_touch on public.rider_performance;
create trigger rider_perf_touch before update on public.rider_performance
  for each row execute function public.touch_updated_at();
drop trigger if exists rider_perf_audit on public.rider_performance;
create trigger rider_perf_audit after update or delete on public.rider_performance
  for each row execute function public.audit_trigger();
-- (inserts are bulk imports, recorded once in import_history + audit_logs)

alter table public.rider_performance enable row level security;

drop policy if exists rider_perf_sel on public.rider_performance;
create policy rider_perf_sel on public.rider_performance for select to authenticated
  using (public.has_permission('performance','view') or public.has_permission('orders','view')
         or public.has_permission('dashboard','view')
         or exists (select 1 from public.riders r where r.id = rider_id and r.profile_id = auth.uid()));
drop policy if exists rider_perf_ins on public.rider_performance;
create policy rider_perf_ins on public.rider_performance for insert to authenticated
  with check (public.has_permission('orders','create'));
drop policy if exists rider_perf_upd on public.rider_performance;
create policy rider_perf_upd on public.rider_performance for update to authenticated
  using (public.has_permission('orders','edit')) with check (public.has_permission('orders','edit'));
drop policy if exists rider_perf_del on public.rider_performance;
create policy rider_perf_del on public.rider_performance for delete to authenticated
  using (public.has_permission('orders','delete'));

grant select, insert, update, delete on public.rider_performance to authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant all on public.rider_performance to service_role;
  end if;
end $$;

-- import_history kinds: add performance
alter table public.import_history drop constraint if exists import_history_kind_check;
alter table public.import_history add constraint import_history_kind_check
  check (kind in ('accounts','riders','employees','orders','performance','cities','other'));

-- ---------------------------------------------------------------------
-- Analytics (SECURITY INVOKER: callers only aggregate rows RLS lets them see)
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
         count(p.id), coalesce(sum(p.orders_completed),0), coalesce(sum(p.orders_cancelled),0),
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
  select p.work_date, count(distinct p.rider_id),
         coalesce(sum(p.orders_completed),0), coalesce(sum(p.orders_cancelled),0),
         coalesce(sum(p.working_hours),0), coalesce(sum(p.actual_hours),0)
    from public.rider_performance p
   where p.work_date between p_from and p_to
     and (p_city is null or p.city_id = p_city)
     and (p_platform is null or p.platform_id = p_platform)
   group by p.work_date
   order by p.work_date;
$$;

grant execute on function public.performance_by_rider(date, date, uuid, uuid) to authenticated;
grant execute on function public.performance_daily(date, date, uuid, uuid) to authenticated;
revoke all on function public.performance_by_rider(date, date, uuid, uuid) from anon;
revoke all on function public.performance_daily(date, date, uuid, uuid) from anon;

-- importers update their own import's summary counts
update public.modules set actions = '{view,create,edit,approve}' where key = 'data_import';
