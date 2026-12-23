-- =====================================================================
-- 14: delete a whole payroll month (for test months)
--   Super admin only. The month (YYYY-MM) must be typed to confirm.
--   Removes the month, its rider lines, bonus/deduction items, statement
--   signatures and any money-out entries of its transferred salaries.
--   One audit record keeps what was deleted (counts and totals).
-- =====================================================================
create or replace function public.payroll_period_guard()
returns trigger language plpgsql as $$
begin
  if coalesce(current_setting('app.payroll_purge', true), '') = '1' then return coalesce(new, old); end if;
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

create or replace function public.payroll_line_guard()
returns trigger language plpgsql as $$
declare st text; pid uuid := coalesce(new.period_id, old.period_id);
        via_rpc boolean := coalesce(current_setting('app.payroll_transfer', true), '') = '1';
begin
  if coalesce(current_setting('app.payroll_purge', true), '') = '1' then return coalesce(new, old); end if;
  select status into st from public.payroll_periods where id = pid;
  if tg_op = 'UPDATE' and (new.transfer_status is distinct from old.transfer_status
      or new.transferred_at is distinct from old.transferred_at or new.transferred_by is distinct from old.transferred_by
      or new.transfer_note is distinct from old.transfer_note
      or new.released_at is distinct from old.released_at or new.released_by is distinct from old.released_by
      or new.approved_at is distinct from old.approved_at or new.approved_by is distinct from old.approved_by) then
    if not via_rpc then raise exception 'Use the statement functions to change transfer or finalize status'; end if;
  end if;
  if via_rpc and tg_op = 'UPDATE' then
    if (to_jsonb(new) - array['transfer_status','transferred_at','transferred_by','transfer_note','released_at','released_by','approved_at','approved_by','updated_at','net_amount'])
       is distinct from (to_jsonb(old) - array['transfer_status','transferred_at','transferred_by','transfer_note','released_at','released_by','approved_at','approved_by','updated_at','net_amount']) then
      raise exception 'Only approval, transfer or finalize status can change here';
    end if;
    return new;
  end if;
  if st in ('approved','paid') then raise exception 'This payroll month is approved and locked'; end if;
  if tg_op <> 'INSERT' and old.approved_at is not null then raise exception 'This rider''s salary is approved and locked'; end if;
  if st = 'calculated' and tg_op = 'UPDATE' and
     (new.avg_distance_km is distinct from old.avg_distance_km or new.additions <> old.additions
      or new.deductions <> old.deductions or new.orders_override is distinct from old.orders_override) then
    update public.payroll_periods set status = 'draft' where id = pid;
  end if;
  return coalesce(new, old);
end $$;

create or replace function public.payroll_adjustment_changed()
returns trigger language plpgsql as $$
declare st text; appr timestamptz;
begin
  if coalesce(current_setting('app.payroll_purge', true), '') = '1' then return null; end if;
  select p.status, l.approved_at into st, appr from public.payroll_lines l join public.payroll_periods p on p.id = l.period_id
   where l.id = coalesce(new.line_id, old.line_id);
  if st in ('approved','paid') then raise exception 'This payroll month is approved and locked'; end if;
  if appr is not null then raise exception 'This rider''s salary is approved and locked'; end if;
  if tg_op <> 'INSERT' and pg_trigger_depth() = 1 then perform public.recompute_payroll_line(old.line_id); end if;
  if tg_op <> 'DELETE' and pg_trigger_depth() = 1 then perform public.recompute_payroll_line(new.line_id); end if;
  return null;
end $$;

create or replace function public.delete_payroll_month(p_period uuid, p_confirm text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare per public.payroll_periods%rowtype; n_lines int; n_sig int; n_adj int; net numeric;
begin
  if not exists (select 1 from public.profiles where id = auth.uid() and is_super_admin and status = 'active') then
    raise exception 'Only the super admin can delete a payroll month';
  end if;
  select * into per from public.payroll_periods where id = p_period for update;
  if not found then raise exception 'Payroll month not found'; end if;
  if coalesce(p_confirm, '') <> to_char(per.month, 'YYYY-MM') then
    raise exception 'Type % to confirm', to_char(per.month, 'YYYY-MM');
  end if;
  select count(*), coalesce(sum(net_amount), 0) into n_lines, net from public.payroll_lines where period_id = p_period;
  select count(*) into n_sig from public.payroll_signatures g join public.payroll_lines l on l.id = g.line_id where l.period_id = p_period;
  select count(*) into n_adj from public.payroll_adjustments a join public.payroll_lines l on l.id = a.line_id where l.period_id = p_period;
  perform set_config('app.payroll_purge', '1', true);
  delete from public.payroll_signatures where line_id in (select id from public.payroll_lines where period_id = p_period);
  delete from public.payroll_adjustments where line_id in (select id from public.payroll_lines where period_id = p_period);
  if to_regclass('public.financial_transactions') is not null then
    execute 'delete from public.financial_transactions where source_type = ''payroll'' and source_id in (select id from public.payroll_lines where period_id = $1)' using p_period;
  end if;
  delete from public.payroll_lines where period_id = p_period;
  delete from public.payroll_periods where id = p_period;
  perform set_config('app.payroll_purge', '', true);
  insert into public.audit_logs (user_id, action, table_name, record_id, old_values, details)
  values (auth.uid(), 'delete_payroll_month', 'payroll_periods', p_period::text, to_jsonb(per),
          jsonb_build_object('lines', n_lines, 'signatures', n_sig, 'adjustments', n_adj, 'net_total', net));
  return jsonb_build_object('lines', n_lines, 'signatures', n_sig, 'adjustments', n_adj);
end $$;
revoke all on function public.delete_payroll_month(uuid, text) from public;
grant execute on function public.delete_payroll_month(uuid, text) to authenticated;
