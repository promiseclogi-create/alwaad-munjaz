-- =====================================================================
-- 13: finance — income, expenses, advances, one money ledger
--   * Categories and money accounts (bank / cash) are set by the admin;
--     nothing about the company's real money is pre-filled.
--   * Every balance comes from public.financial_transactions. That table is
--     written only by the triggers below, from the source record:
--       income received  -> money in      expense paid -> money out
--       advance given    -> money out     repayment    -> money in
--       payroll line marked transferred   -> money out (net salary)
--       account opening balance           -> money in
--     Changing or deleting the source record changes its ledger row, and the
--     audit log keeps every version.
--   * Advances: remaining = amount - repayments, never below zero.
--     Repayments can be partial. Riders see their own advances.
-- =====================================================================

-- ---------- categories ------------------------------------------------
create table if not exists public.finance_categories (
  id         uuid primary key default gen_random_uuid(),
  kind       text not null check (kind in ('income','expense')),
  name_ar    text not null,
  name_en    text not null,
  is_active  boolean not null default true,
  sort_order int not null default 0,
  created_at timestamptz not null default now(),
  unique (kind, name_en)
);
-- generic starting categories; rename, hide or add more in the app
insert into public.finance_categories (kind, name_ar, name_en, sort_order) values
  ('income',  'إيرادات منصات التوصيل', 'Delivery platform revenue', 10),
  ('income',  'إيرادات أخرى',          'Other income',              90),
  ('expense', 'إيجار السيارات',        'Car rent',                  10),
  ('expense', 'الوقود',                'Fuel',                      20),
  ('expense', 'صيانة',                 'Maintenance',               30),
  ('expense', 'إيجار المكتب',          'Office rent',               40),
  ('expense', 'رسوم حكومية',           'Government fees',           50),
  ('expense', 'مصروفات أخرى',          'Other expenses',            90)
on conflict (kind, name_en) do nothing;

-- ---------- money accounts --------------------------------------------
create table if not exists public.finance_accounts (
  id              uuid primary key default gen_random_uuid(),
  name            text not null unique,
  kind            text not null default 'bank' check (kind in ('bank','cash')),
  opening_balance numeric(14,2) not null default 0 check (opening_balance >= 0),
  opening_date    date not null default current_date,
  is_active       boolean not null default true,
  notes           text,
  created_at      timestamptz not null default now()
);

-- ---------- the ledger -------------------------------------------------
create table if not exists public.financial_transactions (
  id          uuid primary key default gen_random_uuid(),
  txn_date    date not null,
  direction   text not null check (direction in ('in','out')),
  amount      numeric(14,2) not null check (amount > 0),
  account_id  uuid references public.finance_accounts(id),
  source_type text not null check (source_type in ('opening','income','expense','advance','advance_repayment','payroll')),
  source_id   uuid not null,
  description text,
  created_at  timestamptz not null default now(),
  unique (source_type, source_id)
);
create index if not exists fin_txn_date_idx on public.financial_transactions(txn_date);

-- insert, update or remove the ledger row for one source record
create or replace function public._ledger_put(p_type text, p_id uuid, p_on boolean, p_date date, p_dir text,
                                              p_amount numeric, p_account uuid, p_desc text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not p_on or coalesce(p_amount, 0) <= 0 then
    delete from public.financial_transactions where source_type = p_type and source_id = p_id;
    return;
  end if;
  insert into public.financial_transactions (txn_date, direction, amount, account_id, source_type, source_id, description)
  values (p_date, p_dir, p_amount, p_account, p_type, p_id, p_desc)
  on conflict (source_type, source_id) do update set txn_date = excluded.txn_date, direction = excluded.direction,
    amount = excluded.amount, account_id = excluded.account_id, description = excluded.description;
end $$;
revoke all on function public._ledger_put(text, uuid, boolean, date, text, numeric, uuid, text) from public, authenticated;

create or replace function public.finance_accounts_ledger()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then perform public._ledger_put('opening', old.id, false, null, null, null, null, null); return old; end if;
  perform public._ledger_put('opening', new.id, true, new.opening_date, 'in', new.opening_balance, new.id, 'Opening balance: ' || new.name);
  return new;
end $$;
drop trigger if exists finance_accounts_ledger on public.finance_accounts;
create trigger finance_accounts_ledger after insert or update or delete on public.finance_accounts
  for each row execute function public.finance_accounts_ledger();

-- ---------- income ------------------------------------------------------
create table if not exists public.income (
  id            uuid primary key default gen_random_uuid(),
  income_date   date not null,
  category_id   uuid not null references public.finance_categories(id),
  platform_id   uuid references public.delivery_platforms(id),
  city_id       uuid references public.cities(id),
  description   text,
  amount        numeric(14,2) not null check (amount > 0),
  status        text not null default 'received' check (status in ('received','outstanding')),
  due_date      date,
  received_date date,
  account_id    uuid references public.finance_accounts(id),
  reference     text,
  attachment_path text,
  created_by    uuid default auth.uid() references public.profiles(id),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  constraint income_received_date check (status <> 'received' or received_date is not null)
);
create index if not exists income_date_idx on public.income(income_date);

create or replace function public.income_ledger()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then perform public._ledger_put('income', old.id, false, null, null, null, null, null); return old; end if;
  perform public._ledger_put('income', new.id, new.status = 'received', new.received_date, 'in', new.amount, new.account_id,
                             coalesce(new.description, (select name_en from public.finance_categories where id = new.category_id)));
  return new;
end $$;
drop trigger if exists income_ledger on public.income;
create trigger income_ledger after insert or update or delete on public.income for each row execute function public.income_ledger();

-- ---------- expenses ----------------------------------------------------
create table if not exists public.expenses (
  id            uuid primary key default gen_random_uuid(),
  expense_date  date not null,
  category_id   uuid not null references public.finance_categories(id),
  department    text,
  city_id       uuid references public.cities(id),
  vendor        text,
  description   text,
  amount        numeric(14,2) not null check (amount > 0),
  status        text not null default 'paid' check (status in ('paid','unpaid')),
  due_date      date,
  paid_date     date,
  account_id    uuid references public.finance_accounts(id),
  reference     text,
  is_recurring  boolean not null default false,
  recur_every   text check (recur_every in ('monthly','quarterly','yearly')),
  repeated_from uuid references public.expenses(id) on delete set null,
  attachment_path text,
  created_by    uuid default auth.uid() references public.profiles(id),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  constraint expenses_paid_date check (status <> 'paid' or paid_date is not null),
  constraint expenses_recur check (not is_recurring or recur_every is not null)
);
create index if not exists expenses_date_idx on public.expenses(expense_date);

create or replace function public.expenses_ledger()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then perform public._ledger_put('expense', old.id, false, null, null, null, null, null); return old; end if;
  perform public._ledger_put('expense', new.id, new.status = 'paid', new.paid_date, 'out', new.amount, new.account_id,
                             coalesce(new.description, new.vendor, (select name_en from public.finance_categories where id = new.category_id)));
  return new;
end $$;
drop trigger if exists expenses_ledger on public.expenses;
create trigger expenses_ledger after insert or update or delete on public.expenses for each row execute function public.expenses_ledger();

-- next copy of a recurring expense, as unpaid (never paid automatically)
create or replace function public.repeat_expense(p_expense uuid)
returns uuid language plpgsql security invoker set search_path = public as $$
declare e public.expenses%rowtype; step interval; nid uuid;
begin
  select * into e from public.expenses where id = p_expense;
  if not found then raise exception 'Expense not found'; end if;
  if not e.is_recurring then raise exception 'This expense is not recurring'; end if;
  step := case e.recur_every when 'monthly' then interval '1 month' when 'quarterly' then interval '3 months' else interval '1 year' end;
  if exists (select 1 from public.expenses where repeated_from = e.id) then raise exception 'The next copy already exists'; end if;
  insert into public.expenses (expense_date, category_id, department, city_id, vendor, description, amount, status, due_date,
                               account_id, is_recurring, recur_every, repeated_from)
  values ((e.expense_date + step)::date, e.category_id, e.department, e.city_id, e.vendor, e.description, e.amount, 'unpaid',
          (coalesce(e.due_date, e.expense_date) + step)::date, e.account_id, true, e.recur_every, e.id)
  returning id into nid;
  return nid;
end $$;

-- ---------- advances ----------------------------------------------------
create table if not exists public.advances (
  id          uuid primary key default gen_random_uuid(),
  person_type text not null check (person_type in ('rider','employee')),
  rider_id    uuid references public.riders(id),
  employee_id uuid references public.employees(id),
  amount      numeric(14,2) not null check (amount > 0),
  issue_date  date not null,
  account_id  uuid references public.finance_accounts(id),
  reason      text,
  notes       text,
  created_by  uuid default auth.uid() references public.profiles(id),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint advances_person check ((person_type = 'rider' and rider_id is not null and employee_id is null)
                                 or (person_type = 'employee' and employee_id is not null and rider_id is null))
);
create table if not exists public.advance_repayments (
  id         uuid primary key default gen_random_uuid(),
  advance_id uuid not null references public.advances(id) on delete restrict,
  paid_date  date not null,
  amount     numeric(14,2) not null check (amount > 0),
  method     text not null default 'cash' check (method in ('cash','bank','salary')),
  account_id uuid references public.finance_accounts(id),
  note       text,
  created_by uuid default auth.uid() references public.profiles(id),
  created_at timestamptz not null default now()
);
create index if not exists advance_repayments_adv_idx on public.advance_repayments(advance_id);

-- remaining balance is always computed, never typed in
create or replace view public.advance_balances with (security_invoker = true) as
  select a.*, coalesce(r.repaid, 0)::numeric(14,2) as repaid, (a.amount - coalesce(r.repaid, 0))::numeric(14,2) as remaining,
         r.last_paid
  from public.advances a
  left join (select advance_id, sum(amount) as repaid, max(paid_date) as last_paid from public.advance_repayments group by advance_id) r
    on r.advance_id = a.id;

create or replace function public.advance_guard()
returns trigger language plpgsql as $$
declare total numeric; adv numeric;
begin
  if tg_table_name = 'advance_repayments' then
    select amount into adv from public.advances where id = new.advance_id;
    select coalesce(sum(amount), 0) into total from public.advance_repayments where advance_id = new.advance_id and id <> new.id;
    if total + new.amount > adv then
      raise exception 'Repayment is more than the remaining balance (%)', adv - total;
    end if;
  else
    select coalesce(sum(amount), 0) into total from public.advance_repayments where advance_id = new.id;
    if new.amount < total then raise exception 'The advance cannot be less than what is already repaid (%)', total; end if;
  end if;
  return new;
end $$;
drop trigger if exists advance_repayments_guard on public.advance_repayments;
create trigger advance_repayments_guard before insert or update on public.advance_repayments
  for each row execute function public.advance_guard();
drop trigger if exists advances_guard on public.advances;
create trigger advances_guard before update on public.advances for each row execute function public.advance_guard();

create or replace function public.advances_ledger()
returns trigger language plpgsql security definer set search_path = public as $$
declare who text;
begin
  if tg_table_name = 'advances' then
    if tg_op = 'DELETE' then perform public._ledger_put('advance', old.id, false, null, null, null, null, null); return old; end if;
    select coalesce((select rider_code || ' ' || full_name from public.riders where id = new.rider_id),
                    (select employee_code || ' ' || full_name from public.employees where id = new.employee_id)) into who;
    perform public._ledger_put('advance', new.id, true, new.issue_date, 'out', new.amount, new.account_id, 'Advance: ' || coalesce(who, ''));
    return new;
  end if;
  if tg_op = 'DELETE' then perform public._ledger_put('advance_repayment', old.id, false, null, null, null, null, null); return old; end if;
  -- a repayment taken from the salary is not cash coming in: the salary paid is lower instead
  perform public._ledger_put('advance_repayment', new.id, new.method <> 'salary', new.paid_date, 'in', new.amount, new.account_id, 'Advance repayment');
  return new;
end $$;
drop trigger if exists advances_ledger on public.advances;
create trigger advances_ledger after insert or update or delete on public.advances for each row execute function public.advances_ledger();
drop trigger if exists advance_repayments_ledger on public.advance_repayments;
create trigger advance_repayments_ledger after insert or update or delete on public.advance_repayments for each row execute function public.advances_ledger();

-- ---------- payroll transfers become money out ---------------------------
create or replace function public.payroll_transfer_ledger()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then perform public._ledger_put('payroll', old.id, false, null, null, null, null, null); return old; end if;
  perform public._ledger_put('payroll', new.id, new.transfer_status = 'transferred', coalesce(new.transferred_at::date, current_date), 'out',
                             new.net_amount, null,
                             'Salary ' || to_char((select month from public.payroll_periods where id = new.period_id), 'YYYY-MM') || ': ' ||
                             coalesce((select rider_code from public.riders where id = new.rider_id), ''));
  return new;
end $$;
drop trigger if exists payroll_transfer_ledger on public.payroll_lines;
create trigger payroll_transfer_ledger after update of transfer_status, transferred_at or delete on public.payroll_lines
  for each row execute function public.payroll_transfer_ledger();
-- transfers recorded before this migration
insert into public.financial_transactions (txn_date, direction, amount, account_id, source_type, source_id, description)
select coalesce(l.transferred_at::date, current_date), 'out', l.net_amount, null, 'payroll', l.id, 'Salary'
  from public.payroll_lines l where l.transfer_status = 'transferred' and l.net_amount > 0
on conflict (source_type, source_id) do nothing;

-- ---------- updated_at, audit ------------------------------------------
do $$ declare t text; begin
  foreach t in array array['income','expenses','advances'] loop
    execute format('drop trigger if exists %1$s_touch on public.%1$s', t);
    execute format('create trigger %1$s_touch before update on public.%1$s for each row execute function public.touch_updated_at()', t);
  end loop;
  foreach t in array array['finance_categories','finance_accounts','income','expenses','advances','advance_repayments'] loop
    execute format('drop trigger if exists %1$s_audit on public.%1$s', t);
    execute format('create trigger %1$s_audit after insert or update or delete on public.%1$s for each row execute function public.audit_trigger()', t);
  end loop;
end $$;

-- ---------- RLS -----------------------------------------------------------
create or replace function public.has_any_finance()
returns boolean language sql stable security definer set search_path = public as $$
  select public.has_permission('income','view') or public.has_permission('expenses','view')
      or public.has_permission('advances','view') or public.has_permission('finance_reports','view');
$$;
grant execute on function public.has_any_finance() to authenticated;

alter table public.finance_categories enable row level security;
alter table public.finance_accounts enable row level security;
alter table public.financial_transactions enable row level security;
alter table public.income enable row level security;
alter table public.expenses enable row level security;
alter table public.advances enable row level security;
alter table public.advance_repayments enable row level security;

do $$ declare p record; begin
  for p in select policyname, tablename from pg_policies where schemaname = 'public'
            and tablename in ('finance_categories','finance_accounts','financial_transactions','income','expenses','advances','advance_repayments') loop
    execute format('drop policy %I on public.%I', p.policyname, p.tablename);
  end loop;
end $$;

create policy fin_cat_sel on public.finance_categories for select to authenticated using (public.has_any_finance());
create policy fin_cat_write on public.finance_categories for all to authenticated
  using (public.has_permission(case kind when 'income' then 'income' else 'expenses' end, 'edit'))
  with check (public.has_permission(case kind when 'income' then 'income' else 'expenses' end, 'edit'));

create policy fin_acc_sel on public.finance_accounts for select to authenticated using (public.has_any_finance());
create policy fin_acc_write on public.finance_accounts for all to authenticated
  using (public.has_permission('settings','edit')) with check (public.has_permission('settings','edit'));

create policy fin_txn_sel on public.financial_transactions for select to authenticated
  using (public.has_permission('finance_reports','view'));

create policy income_sel on public.income for select to authenticated using (public.has_permission('income','view'));
create policy income_ins on public.income for insert to authenticated with check (public.has_permission('income','create'));
create policy income_upd on public.income for update to authenticated using (public.has_permission('income','edit')) with check (public.has_permission('income','edit'));
create policy income_del on public.income for delete to authenticated using (public.has_permission('income','delete'));

create policy expenses_sel on public.expenses for select to authenticated using (public.has_permission('expenses','view'));
create policy expenses_ins on public.expenses for insert to authenticated with check (public.has_permission('expenses','create'));
create policy expenses_upd on public.expenses for update to authenticated using (public.has_permission('expenses','edit')) with check (public.has_permission('expenses','edit'));
create policy expenses_del on public.expenses for delete to authenticated using (public.has_permission('expenses','delete'));

create policy advances_sel on public.advances for select to authenticated using (public.has_permission('advances','view'));
create policy advances_own on public.advances for select to authenticated
  using (exists (select 1 from public.riders r where r.id = rider_id and r.profile_id = auth.uid()));
create policy advances_ins on public.advances for insert to authenticated with check (public.has_permission('advances','create'));
create policy advances_upd on public.advances for update to authenticated using (public.has_permission('advances','edit')) with check (public.has_permission('advances','edit'));
create policy advances_del on public.advances for delete to authenticated using (public.has_permission('advances','delete'));

create or replace function public.advance_is_mine(p_advance uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.advances a join public.riders r on r.id = a.rider_id where a.id = p_advance and r.profile_id = auth.uid());
$$;
grant execute on function public.advance_is_mine(uuid) to authenticated;
create policy adv_rep_sel on public.advance_repayments for select to authenticated
  using (public.has_permission('advances','view') or public.advance_is_mine(advance_id));
create policy adv_rep_ins on public.advance_repayments for insert to authenticated with check (public.has_permission('advances','edit'));
create policy adv_rep_upd on public.advance_repayments for update to authenticated using (public.has_permission('advances','edit')) with check (public.has_permission('advances','edit'));
create policy adv_rep_del on public.advance_repayments for delete to authenticated using (public.has_permission('advances','delete'));

grant select, insert, update, delete on public.finance_categories, public.finance_accounts, public.income, public.expenses,
  public.advances, public.advance_repayments to authenticated;
grant select on public.financial_transactions, public.advance_balances to authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant all on public.finance_categories, public.finance_accounts, public.financial_transactions, public.income, public.expenses,
      public.advances, public.advance_repayments to service_role;
    grant select on public.advance_balances to service_role;
  end if;
end $$;

-- ---------- reports ---------------------------------------------------------
-- money in / out per month (cash basis, from the ledger), with running balance
create or replace function public.cash_flow_monthly(p_from date, p_to date)
returns table (month date, money_in numeric, money_out numeric, net numeric, closing_balance numeric)
language sql stable security invoker set search_path = public as $$
  with m as (
    select date_trunc('month', d)::date as month
    from generate_series(date_trunc('month', p_from), date_trunc('month', p_to), interval '1 month') d
  ), t as (
    select date_trunc('month', txn_date)::date as month,
           sum(amount) filter (where direction = 'in') as i, sum(amount) filter (where direction = 'out') as o
    from public.financial_transactions where txn_date <= p_to group by 1
  ), before as (
    select coalesce(sum(case direction when 'in' then amount else -amount end), 0) as b
    from public.financial_transactions where txn_date < date_trunc('month', p_from)
  )
  select m.month, coalesce(t.i, 0), coalesce(t.o, 0), coalesce(t.i, 0) - coalesce(t.o, 0),
         (select b from before) + sum(coalesce(t.i, 0) - coalesce(t.o, 0)) over (order by m.month)
  from m left join t on t.month = m.month order by m.month;
$$;

-- profit and loss per month (accrual basis: income and expenses by their own date,
-- payroll by the payroll month, approved salaries only)
create or replace function public.profit_loss_monthly(p_from date, p_to date)
returns table (month date, income numeric, expenses numeric, payroll numeric, profit numeric)
language sql stable security invoker set search_path = public as $$
  with m as (
    select date_trunc('month', d)::date as month
    from generate_series(date_trunc('month', p_from), date_trunc('month', p_to), interval '1 month') d
  ), i as (select date_trunc('month', income_date)::date as month, sum(amount) as v from public.income
            where income_date between p_from and p_to group by 1),
     e as (select date_trunc('month', expense_date)::date as month, sum(amount) as v from public.expenses
            where expense_date between p_from and p_to group by 1),
     p as (select per.month, sum(l.net_amount) as v from public.payroll_lines l join public.payroll_periods per on per.id = l.period_id
            where per.month between date_trunc('month', p_from) and p_to and public.payroll_line_approved(l.id) group by 1)
  select m.month, coalesce(i.v, 0), coalesce(e.v, 0), coalesce(p.v, 0), coalesce(i.v, 0) - coalesce(e.v, 0) - coalesce(p.v, 0)
  from m left join i using (month) left join e using (month) left join p using (month) order by m.month;
$$;

create or replace function public.account_balances()
returns table (account_id uuid, name text, kind text, balance numeric)
language sql stable security invoker set search_path = public as $$
  select a.id, a.name, a.kind, coalesce(sum(case t.direction when 'in' then t.amount else -t.amount end), 0)
  from public.finance_accounts a left join public.financial_transactions t on t.account_id = a.id
  group by a.id, a.name, a.kind order by a.name;
$$;
grant execute on function public.cash_flow_monthly(date, date), public.profit_loss_monthly(date, date), public.account_balances(),
  public.repeat_expense(uuid) to authenticated;

-- ---------- private bucket for receipts and invoices -------------------
do $$ begin
  if exists (select 1 from pg_namespace where nspname = 'storage') then
    insert into storage.buckets (id, name, public) values ('finance','finance', false) on conflict (id) do nothing;
    execute 'drop policy if exists finance_read on storage.objects';
    execute 'drop policy if exists finance_write on storage.objects';
    execute 'drop policy if exists finance_delete on storage.objects';
    execute $p$create policy finance_read on storage.objects for select to authenticated
             using (bucket_id = 'finance' and ((storage.foldername(name))[1] = 'income' and public.has_permission('income','view')
                                           or (storage.foldername(name))[1] = 'expenses' and public.has_permission('expenses','view')))$p$;
    execute $p$create policy finance_write on storage.objects for insert to authenticated
             with check (bucket_id = 'finance' and ((storage.foldername(name))[1] = 'income' and (public.has_permission('income','create') or public.has_permission('income','edit'))
                                                or (storage.foldername(name))[1] = 'expenses' and (public.has_permission('expenses','create') or public.has_permission('expenses','edit'))))$p$;
    execute $p$create policy finance_delete on storage.objects for delete to authenticated
             using (bucket_id = 'finance' and ((storage.foldername(name))[1] = 'income' and public.has_permission('income','edit')
                                           or (storage.foldername(name))[1] = 'expenses' and public.has_permission('expenses','edit')))$p$;
  end if;
end $$;
