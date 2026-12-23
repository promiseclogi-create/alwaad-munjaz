-- =====================================================================
-- 10: salary statements
--   * Uploading or approving payroll shows riders nothing. An approver
--     finalizes statements (one rider or all at once) in an approved month;
--     only then does the rider see his own statement (read only, through
--     my_payroll_statements / payroll_statement).
--   * The rider signs his statement by drawing on the screen; an approver
--     (payroll.approve) signs it to verify it. Each signature is saved once
--     and cannot be changed or deleted by anyone through the API.
--   * Per rider and month the transfer status (transferred / not transferred)
--     is set by someone with payroll.edit, only on an approved month, and the
--     rider sees it.
-- Signatures and transfer changes only go through the security-definer
-- functions below; direct table writes are refused.
-- =====================================================================

alter table public.payroll_lines
  add column if not exists transfer_status text not null default 'not_transferred',
  add column if not exists transferred_at timestamptz,
  add column if not exists transferred_by uuid references public.profiles(id),
  add column if not exists transfer_note text,
  add column if not exists released_at timestamptz,
  add column if not exists released_by uuid references public.profiles(id);

-- the rider may see a line only when its month is approved AND the line is finalized
create or replace function public.payroll_line_released(p_line uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.payroll_lines l join public.payroll_periods p on p.id = l.period_id
                  where l.id = p_line and l.released_at is not null and p.status in ('approved','paid'));
$$;
create or replace function public.payroll_period_has_my_released_line(p_period uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.payroll_lines l join public.riders r on r.id = l.rider_id
                  where l.period_id = p_period and r.profile_id = auth.uid() and l.released_at is not null);
$$;
revoke all on function public.payroll_line_released(uuid), public.payroll_period_has_my_released_line(uuid) from public;
grant execute on function public.payroll_line_released(uuid), public.payroll_period_has_my_released_line(uuid) to authenticated;

drop policy if exists payroll_lines_own on public.payroll_lines;
create policy payroll_lines_own on public.payroll_lines for select to authenticated
  using (exists (select 1 from public.riders r where r.id = rider_id and r.profile_id = auth.uid())
         and public.payroll_line_released(id));
drop policy if exists payroll_periods_own on public.payroll_periods;
create policy payroll_periods_own on public.payroll_periods for select to authenticated
  using (status in ('approved','paid') and public.payroll_period_has_my_released_line(id));
drop policy if exists payroll_adjustments_own on public.payroll_adjustments;
create policy payroll_adjustments_own on public.payroll_adjustments for select to authenticated
  using (exists (select 1 from public.payroll_lines l join public.riders r on r.id = l.rider_id
                  where l.id = line_id and r.profile_id = auth.uid() and public.payroll_line_released(l.id)));
do $$ begin
  alter table public.payroll_lines add constraint payroll_lines_transfer_status_chk
    check (transfer_status in ('not_transferred','transferred'));
exception when duplicate_object then null; end $$;

create table if not exists public.payroll_signatures (
  id          uuid primary key default gen_random_uuid(),
  line_id     uuid not null references public.payroll_lines(id) on delete restrict,
  signer_role text not null check (signer_role in ('rider','admin')),
  image       text not null check (image like 'data:image/png;base64,%' and length(image) < 400000),
  signer_name text not null default '',
  signed_by   uuid not null references public.profiles(id),
  signed_at   timestamptz not null default now(),
  unique (line_id, signer_role)
);
alter table public.payroll_signatures enable row level security;
drop policy if exists payroll_signatures_sel on public.payroll_signatures;
drop policy if exists payroll_signatures_own on public.payroll_signatures;
create policy payroll_signatures_sel on public.payroll_signatures for select to authenticated
  using (public.has_permission('payroll','view'));
create policy payroll_signatures_own on public.payroll_signatures for select to authenticated
  using (exists (select 1 from public.payroll_lines l join public.riders r on r.id = l.rider_id
                  where l.id = line_id and r.profile_id = auth.uid() and public.payroll_line_released(l.id)));
revoke all on public.payroll_signatures from authenticated;
grant select on public.payroll_signatures to authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then grant all on public.payroll_signatures to service_role; end if;
end $$;

-- lines: approved months stay locked, except the transfer and finalize columns,
-- and those only through set_payroll_transfer / release_payroll_statements
-- (they set app.payroll_transfer for the transaction)
create or replace function public.payroll_line_guard()
returns trigger language plpgsql as $$
declare st text; pid uuid := coalesce(new.period_id, old.period_id);
        via_rpc boolean := coalesce(current_setting('app.payroll_transfer', true), '') = '1';
begin
  select status into st from public.payroll_periods where id = pid;
  if tg_op = 'UPDATE' and (new.transfer_status is distinct from old.transfer_status
      or new.transferred_at is distinct from old.transferred_at or new.transferred_by is distinct from old.transferred_by
      or new.transfer_note is distinct from old.transfer_note
      or new.released_at is distinct from old.released_at or new.released_by is distinct from old.released_by) then
    if not via_rpc then raise exception 'Use the statement functions to change transfer or finalize status'; end if;
  end if;
  if via_rpc and tg_op = 'UPDATE' then
    if (to_jsonb(new) - array['transfer_status','transferred_at','transferred_by','transfer_note','released_at','released_by','updated_at','net_amount'])
       is distinct from (to_jsonb(old) - array['transfer_status','transferred_at','transferred_by','transfer_note','released_at','released_by','updated_at','net_amount']) then
      raise exception 'Only the transfer or finalize status can change here';
    end if;
    return new;
  end if;
  if st in ('approved','paid') then raise exception 'This payroll month is approved and locked'; end if;
  if st = 'calculated' and tg_op = 'UPDATE' and
     (new.avg_distance_km is distinct from old.avg_distance_km or new.additions <> old.additions
      or new.deductions <> old.deductions or new.orders_override is distinct from old.orders_override) then
    update public.payroll_periods set status = 'draft' where id = pid;
  end if;
  return coalesce(new, old);
end $$;

create or replace function public.set_payroll_transfer(p_lines uuid[], p_transferred boolean, p_note text default null)
returns integer language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  if not public.has_permission('payroll','edit') then raise exception 'Not allowed'; end if;
  if exists (select 1 from public.payroll_lines l join public.payroll_periods p on p.id = l.period_id
              where l.id = any(p_lines) and p.status not in ('approved','paid')) then
    raise exception 'Approve the payroll month before recording transfers';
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

-- finalize (or take back) statements so the riders can see them; a statement
-- the rider has already signed cannot be taken back
create or replace function public.release_payroll_statements(p_lines uuid[], p_release boolean)
returns integer language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  if not public.has_permission('payroll','approve') then raise exception 'Not allowed'; end if;
  if exists (select 1 from public.payroll_lines l join public.payroll_periods p on p.id = l.period_id
              where l.id = any(p_lines) and p.status not in ('approved','paid')) then
    raise exception 'Approve the payroll month before finalizing statements';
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

-- who may see one statement: payroll viewers, or the rider himself once the month is approved
create or replace function public.can_see_statement(p_line uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select public.has_permission('payroll','view') or exists (
    select 1 from public.payroll_lines l join public.riders r on r.id = l.rider_id
    where l.id = p_line and r.profile_id = auth.uid() and public.payroll_line_released(l.id));
$$;

create or replace function public.payroll_statement(p_line uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare res jsonb;
begin
  if not public.can_see_statement(p_line) then raise exception 'Not allowed'; end if;
  select jsonb_build_object(
    'line_id', l.id, 'month', p.month, 'period_status', p.status,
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

-- the signed-in rider's statements (approved months only), newest first
create or replace function public.my_payroll_statements()
returns table (line_id uuid, month date, net_amount numeric, transfer_status text, rider_signed boolean, admin_signed boolean)
language sql stable security definer set search_path = public as $$
  select l.id, p.month, l.net_amount, l.transfer_status,
         exists (select 1 from public.payroll_signatures g where g.line_id = l.id and g.signer_role = 'rider'),
         exists (select 1 from public.payroll_signatures g where g.line_id = l.id and g.signer_role = 'admin')
  from public.payroll_lines l
  join public.payroll_periods p on p.id = l.period_id and p.status in ('approved','paid')
  join public.riders r on r.id = l.rider_id and r.profile_id = auth.uid()
  where l.released_at is not null
  order by p.month desc;
$$;

create or replace function public.sign_payroll_statement(p_line uuid, p_role text, p_image text)
returns void language plpgsql security definer set search_path = public as $$
declare st text; owner uuid; nm text;
begin
  select p.status, r.profile_id into st, owner
  from public.payroll_lines l join public.payroll_periods p on p.id = l.period_id join public.riders r on r.id = l.rider_id
  where l.id = p_line;
  if st is null then raise exception 'Statement not found'; end if;
  if st not in ('approved','paid') then raise exception 'The payroll month is not approved yet'; end if;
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

-- summary per line for the admin month view (no images)
create or replace function public.payroll_signature_flags(p_period uuid)
returns table (line_id uuid, rider_signed_at timestamptz, admin_signed_at timestamptz)
language sql stable security definer set search_path = public as $$
  select l.id,
         (select g.signed_at from public.payroll_signatures g where g.line_id = l.id and g.signer_role = 'rider'),
         (select g.signed_at from public.payroll_signatures g where g.line_id = l.id and g.signer_role = 'admin')
  from public.payroll_lines l
  where l.period_id = p_period and public.has_permission('payroll','view');
$$;

revoke all on function public.set_payroll_transfer(uuid[], boolean, text), public.release_payroll_statements(uuid[], boolean), public.can_see_statement(uuid),
  public.payroll_statement(uuid), public.my_payroll_statements(), public.sign_payroll_statement(uuid, text, text),
  public.payroll_signature_flags(uuid) from public;
grant execute on function public.set_payroll_transfer(uuid[], boolean, text), public.release_payroll_statements(uuid[], boolean), public.can_see_statement(uuid),
  public.payroll_statement(uuid), public.my_payroll_statements(), public.sign_payroll_statement(uuid, text, text),
  public.payroll_signature_flags(uuid) to authenticated;
