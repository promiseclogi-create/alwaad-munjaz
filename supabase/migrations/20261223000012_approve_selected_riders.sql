-- =====================================================================
-- 12: approve selected riders
--   An approver can approve one or more riders of a month without
--   approving the whole month. An approved rider is locked (no edits, not
--   recalculated) and can then be finalized for the rider, signed and
--   marked transferred. The other riders stay open. Approving the whole
--   month still works and counts every rider as approved.
-- =====================================================================

alter table public.payroll_lines
  add column if not exists approved_at timestamptz,
  add column if not exists approved_by uuid references public.profiles(id);

create or replace function public.payroll_line_approved(p_line uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.payroll_lines l join public.payroll_periods p on p.id = l.period_id
                  where l.id = p_line and (l.approved_at is not null or p.status in ('approved','paid')));
$$;

-- the rider sees a line only when it is approved (alone or with its month) and finalized
create or replace function public.payroll_line_released(p_line uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.payroll_lines l where l.id = p_line and l.released_at is not null)
         and public.payroll_line_approved(p_line);
$$;

create or replace function public.payroll_period_has_my_released_line(p_period uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.payroll_lines l join public.riders r on r.id = l.rider_id
                  where l.period_id = p_period and r.profile_id = auth.uid() and public.payroll_line_released(l.id));
$$;
drop policy if exists payroll_periods_own on public.payroll_periods;
create policy payroll_periods_own on public.payroll_periods for select to authenticated
  using (public.payroll_period_has_my_released_line(id));

create or replace function public.payroll_line_guard()
returns trigger language plpgsql as $$
declare st text; pid uuid := coalesce(new.period_id, old.period_id);
        via_rpc boolean := coalesce(current_setting('app.payroll_transfer', true), '') = '1';
begin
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
  select p.status, l.approved_at into st, appr from public.payroll_lines l join public.payroll_periods p on p.id = l.period_id
   where l.id = coalesce(new.line_id, old.line_id);
  if st in ('approved','paid') then raise exception 'This payroll month is approved and locked'; end if;
  if appr is not null then raise exception 'This rider''s salary is approved and locked'; end if;
  if tg_op <> 'INSERT' and pg_trigger_depth() = 1 then perform public.recompute_payroll_line(old.line_id); end if;
  if tg_op <> 'DELETE' and pg_trigger_depth() = 1 then perform public.recompute_payroll_line(new.line_id); end if;
  return null;
end $$;

create or replace function public.approve_payroll_lines(p_lines uuid[], p_approve boolean)
returns integer language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  if not public.has_permission('payroll','approve') then raise exception 'Not allowed to approve payroll'; end if;
  if exists (select 1 from public.payroll_lines l join public.payroll_periods p on p.id = l.period_id
              where l.id = any(p_lines) and p.status in ('approved','paid')) then
    raise exception 'This payroll month is already approved as a whole';
  end if;
  if p_approve then
    if exists (select 1 from public.payroll_lines l join public.payroll_periods p on p.id = l.period_id
                where l.id = any(p_lines) and l.approved_at is null and p.status <> 'calculated') then
      raise exception 'Press Calculate before approving';
    end if;
    if exists (select 1 from public.payroll_lines where id = any(p_lines) and approved_at is null and (issue is not null or base_amount is null)) then
      raise exception 'A selected rider still has a problem (no salary system, distance or table row)';
    end if;
  else
    if exists (select 1 from public.payroll_lines where id = any(p_lines) and (released_at is not null or transfer_status = 'transferred'))
       or exists (select 1 from public.payroll_signatures where line_id = any(p_lines)) then
      raise exception 'A finalized, signed or transferred salary cannot be unapproved';
    end if;
  end if;
  perform set_config('app.payroll_transfer', '1', true);
  update public.payroll_lines set
    approved_at = case when p_approve then coalesce(approved_at, now()) end,
    approved_by = case when p_approve then coalesce(approved_by, auth.uid()) end
  where id = any(p_lines);
  get diagnostics n = row_count;
  perform set_config('app.payroll_transfer', '', true);
  return n;
end $$;

create or replace function public.set_payroll_transfer(p_lines uuid[], p_transferred boolean, p_note text default null)
returns integer language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  if not public.has_permission('payroll','edit') then raise exception 'Not allowed'; end if;
  if exists (select 1 from unnest(p_lines) x(id) where not public.payroll_line_approved(x.id)) then
    raise exception 'Approve the rider''s salary before recording the transfer';
  end if;
  perform set_config('app.payroll_transfer', '1', true);
  update public.payroll_lines set
    transfer_status = case when p_transferred then 'transferred' else 'not_transferred' end,
    transferred_at  = case when p_transferred then now() end,
    transferred_by  = case when p_transferred then auth.uid() end,
    transfer_note   = nullif(trim(coalesce(p_note, '')), '')
  where id = any(p_lines);
  get diagnostics n = row_count;
  perform set_config('app.payroll_transfer', '', true);
  return n;
end $$;

create or replace function public.release_payroll_statements(p_lines uuid[], p_release boolean)
returns integer language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  if not public.has_permission('payroll','approve') then raise exception 'Not allowed'; end if;
  if exists (select 1 from unnest(p_lines) x(id) where not public.payroll_line_approved(x.id)) then
    raise exception 'Approve the rider''s salary before finalizing the statement';
  end if;
  if not p_release and exists (select 1 from public.payroll_signatures g where g.line_id = any(p_lines) and g.signer_role = 'rider') then
    raise exception 'A statement the rider has signed cannot be taken back';
  end if;
  perform set_config('app.payroll_transfer', '1', true);
  update public.payroll_lines set
    released_at = case when p_release then coalesce(released_at, now()) end,
    released_by = case when p_release then coalesce(released_by, auth.uid()) end
  where id = any(p_lines);
  get diagnostics n = row_count;
  perform set_config('app.payroll_transfer', '', true);
  return n;
end $$;

create or replace function public.sign_payroll_statement(p_line uuid, p_role text, p_image text)
returns void language plpgsql security definer set search_path = public as $$
declare st text; owner uuid; nm text;
begin
  select case when public.payroll_line_approved(l.id) then 'approved' else p.status end, r.profile_id into st, owner
  from public.payroll_lines l join public.payroll_periods p on p.id = l.period_id join public.riders r on r.id = l.rider_id
  where l.id = p_line;
  if st is null then raise exception 'Statement not found'; end if;
  if st not in ('approved','paid') then raise exception 'This rider''s salary is not approved yet'; end if;
  if p_role = 'rider' then
    if owner is distinct from auth.uid() then raise exception 'Only the rider can sign his own statement'; end if;
    if not public.payroll_line_released(p_line) then raise exception 'This statement is not finalized yet'; end if;
  elsif p_role = 'admin' then
    if not public.has_permission('payroll','approve') then raise exception 'Not allowed'; end if;
  else
    raise exception 'Unknown signer';
  end if;
  if p_image is null or p_image not like 'data:image/png;base64,%' or length(p_image) < 200 then
    raise exception 'The signature is empty';
  end if;
  if exists (select 1 from public.payroll_signatures where line_id = p_line and signer_role = p_role) then
    raise exception 'This statement is already signed';
  end if;
  select coalesce(nullif(full_name, ''), username, '') into nm from public.profiles where id = auth.uid();
  insert into public.payroll_signatures (line_id, signer_role, image, signer_name, signed_by)
  values (p_line, p_role, p_image, coalesce(nm, ''), auth.uid());
  insert into public.audit_logs (user_id, action, table_name, record_id, details)
  values (auth.uid(), 'sign_statement', 'payroll_signatures', p_line::text, jsonb_build_object('role', p_role));
end $$;

create or replace function public.my_payroll_statements()
returns table (line_id uuid, month date, net_amount numeric, transfer_status text, rider_signed boolean, admin_signed boolean)
language sql stable security definer set search_path = public as $$
  select l.id, p.month, l.net_amount, l.transfer_status,
         exists (select 1 from public.payroll_signatures g where g.line_id = l.id and g.signer_role = 'rider'),
         exists (select 1 from public.payroll_signatures g where g.line_id = l.id and g.signer_role = 'admin')
  from public.payroll_lines l
  join public.payroll_periods p on p.id = l.period_id
  join public.riders r on r.id = l.rider_id and r.profile_id = auth.uid()
  where public.payroll_line_released(l.id)
  order by p.month desc;
$$;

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
    -- riders approved one by one are locked: leave their numbers as they are
    if exists (select 1 from public.payroll_lines where period_id = p_period and rider_id = r.rider_id and approved_at is not null) then
      n := n + 1; continue;
    end if;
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

create or replace function public.payroll_statement(p_line uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare res jsonb;
begin
  if not public.can_see_statement(p_line) then raise exception 'Not allowed'; end if;
  select jsonb_build_object(
    'line_id', l.id, 'month', p.month, 'period_status', p.status, 'approved', public.payroll_line_approved(l.id),
    'rider_code', r.rider_code, 'rider_name', r.full_name,
    'system_ar', s.name_ar, 'system_en', s.name_en, 'uses_distance', s.uses_distance,
    'orders', l.orders, 'avg_distance_km', l.avg_distance_km,
    'band_ar', b.name_ar, 'band_en', b.name_en,
    'base_amount', l.base_amount, 'additions', l.additions, 'deductions', l.deductions, 'net_amount', l.net_amount,
    'released_at', l.released_at, 'transfer_status', l.transfer_status, 'transferred_at', l.transferred_at, 'transfer_note', l.transfer_note,
    'adjustments', coalesce((select jsonb_agg(jsonb_build_object('kind', a.kind, 'category', a.category, 'label', a.label,
                                                                  'amount', a.amount, 'waived', a.waived) order by a.kind, a.created_at)
                             from public.payroll_adjustments a where a.line_id = l.id), '[]'::jsonb),
    'signatures', coalesce((select jsonb_object_agg(g.signer_role, jsonb_build_object('image', g.image, 'name', g.signer_name, 'signed_at', g.signed_at))
                            from public.payroll_signatures g where g.line_id = l.id), '{}'::jsonb)
  ) into res
  from public.payroll_lines l
  join public.payroll_periods p on p.id = l.period_id
  join public.riders r on r.id = l.rider_id
  left join public.salary_systems s on s.id = l.system_id
  left join public.salary_bands b on b.id = l.band_id
  where l.id = p_line;
  return res;
end $$;

revoke all on function public.payroll_line_approved(uuid), public.approve_payroll_lines(uuid[], boolean) from public;
grant execute on function public.payroll_line_approved(uuid), public.approve_payroll_lines(uuid[], boolean) to authenticated;
