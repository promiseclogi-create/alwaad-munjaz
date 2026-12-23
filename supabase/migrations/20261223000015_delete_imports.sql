-- =====================================================================
-- 15: delete an uploaded file (undo an import)
--   * Daily orders / hours file: removes the orders (or hours) it brought
--     for that day and platform; a day left with nothing is removed.
--     Approved payroll months keep their own copy of the orders.
--   * Monthly payroll file: removes its bonus/deduction items and the
--     orders and distances it set, for riders that are not approved yet.
--     Approved riders are left unchanged and counted in the answer.
--     The month must then be calculated again.
--   * Rider, account and employee lists cannot be deleted this way: those
--     records have logins, payroll and history. Deactivate riders instead.
--   The file's history row stays, marked "cancelled", with who deleted it.
-- =====================================================================

alter table public.payroll_adjustments add column if not exists import_id uuid references public.import_history(id) on delete set null;
alter table public.payroll_lines add column if not exists upload_import_id uuid references public.import_history(id) on delete set null;
create index if not exists payroll_adj_import_idx on public.payroll_adjustments(import_id);

create or replace function public.delete_import(p_import uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare h public.import_history%rowtype; d date; plat uuid; ord boolean; hrs boolean;
        n int := 0; n_skip int := 0; per uuid; has_dist boolean; tagged boolean;
begin
  select * into h from public.import_history where id = p_import for update;
  if not found then raise exception 'File not found'; end if;
  if h.status = 'cancelled' then raise exception 'This file was already deleted'; end if;

  if h.kind = 'performance' then
    if not (public.has_permission('data_import','create') and public.has_permission('orders','edit')) then
      raise exception 'Not allowed to delete orders and hours files';
    end if;
    d := (h.column_mapping->>'report_date')::date;
    plat := (h.column_mapping->>'platform_id')::uuid;
    ord := jsonb_typeof(h.column_mapping->'orders') = 'object';
    hrs := jsonb_typeof(h.column_mapping->'hours') = 'object';
    if d is null or plat is null then raise exception 'This file has no day recorded, so it cannot be undone'; end if;
    update public.rider_performance set
      orders_completed = case when ord then null else orders_completed end,
      orders_cancelled = case when ord then null else orders_cancelled end,
      working_hours    = case when hrs then null else working_hours end,
      actual_hours     = case when hrs then null else actual_hours end
    where work_date = d and platform_id = plat;
    get diagnostics n = row_count;
    delete from public.rider_performance
     where work_date = d and platform_id = plat
       and orders_completed is null and orders_cancelled is null and working_hours is null and actual_hours is null;

  elsif h.kind = 'other' and h.column_mapping ? 'payroll_month' then
    if not (public.has_permission('payroll','create') or public.has_permission('payroll','edit')) then
      raise exception 'Not allowed to delete payroll files';
    end if;
    select id into per from public.payroll_periods where month = (h.column_mapping->>'payroll_month')::date;
    if per is null then raise exception 'That payroll month no longer exists'; end if;
    if exists (select 1 from public.payroll_periods where id = per and status in ('approved','paid')) then
      raise exception 'The payroll month is approved as a whole, so its file cannot be deleted';
    end if;
    has_dist := exists (select 1 from jsonb_array_elements(coalesce(h.column_mapping->'columns', '[]')) c where c->>'role' = 'distance');
    -- files uploaded before tagging existed are undone month-wide, but only
    -- while no tagged file has been uploaded for that month
    tagged := exists (select 1 from public.payroll_lines where period_id = per and upload_import_id is not null)
           or exists (select 1 from public.payroll_adjustments a join public.payroll_lines l on l.id = a.line_id
                       where l.period_id = per and a.import_id is not null);
    select count(*) into n_skip from public.payroll_lines l
     where l.period_id = per and l.approved_at is not null
       and (l.upload_import_id = p_import or (not tagged and exists (select 1 from public.payroll_adjustments a where a.line_id = l.id and a.source = 'file')));
    -- files uploaded before files were tagged: undo every file item of that month
    delete from public.payroll_adjustments a using public.payroll_lines l
     where a.line_id = l.id and l.period_id = per and l.approved_at is null
       and (a.import_id = p_import or (not tagged and a.source = 'file'));
    update public.payroll_lines l set orders_override = null,
           avg_distance_km = case when has_dist then null else avg_distance_km end, upload_import_id = null
     where l.period_id = per and l.approved_at is null
       and (l.upload_import_id = p_import or (not tagged and l.orders_override is not null));
    get diagnostics n = row_count;

  else
    raise exception 'Rider, account and employee lists cannot be deleted. Deactivate the riders or employees instead.';
  end if;

  update public.import_history set status = 'cancelled',
         errors = coalesce(errors, '[]'::jsonb) || jsonb_build_object('reason', 'deleted', 'by', auth.uid(), 'at', now())
   where id = p_import;
  insert into public.audit_logs (user_id, action, table_name, record_id, details)
  values (auth.uid(), 'delete_import', 'import_history', p_import::text,
          jsonb_build_object('kind', h.kind, 'file', h.file_name, 'rows', n, 'approved_left', n_skip));
  return jsonb_build_object('rows', n, 'approved_left', n_skip);
end $$;
revoke all on function public.delete_import(uuid) from public;
grant execute on function public.delete_import(uuid) to authenticated;
