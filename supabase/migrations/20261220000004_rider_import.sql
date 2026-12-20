-- =====================================================================
-- Phase 2: rider import support
--   * Arabic name + review flag on riders
--   * rider_bank_accounts: bank details kept in their own table so they
--     can be restricted separately from general rider data
-- =====================================================================

alter table public.riders add column if not exists full_name_ar   text;
alter table public.riders add column if not exists needs_review   boolean not null default false;
alter table public.riders add column if not exists review_notes   text;

create table if not exists public.rider_bank_accounts (
  rider_id   uuid primary key references public.riders(id) on delete cascade,
  bank_name  text,
  iban       text check (iban is null or iban ~ '^SA[0-9]{22}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists rider_bank_iban_idx on public.rider_bank_accounts(iban);

drop trigger if exists rider_bank_accounts_touch on public.rider_bank_accounts;
create trigger rider_bank_accounts_touch before update on public.rider_bank_accounts
  for each row execute function public.touch_updated_at();
drop trigger if exists rider_bank_accounts_audit on public.rider_bank_accounts;
create trigger rider_bank_accounts_audit after insert or update or delete on public.rider_bank_accounts
  for each row execute function public.audit_trigger();

alter table public.rider_bank_accounts enable row level security;

-- read: payroll viewers, rider editors, or the rider themself
drop policy if exists rider_bank_sel on public.rider_bank_accounts;
create policy rider_bank_sel on public.rider_bank_accounts for select to authenticated
  using (public.has_permission('payroll','view') or public.has_permission('riders','edit')
         or exists (select 1 from public.riders r where r.id = rider_id and r.profile_id = auth.uid()));
-- write: rider editors or payroll editors
drop policy if exists rider_bank_ins on public.rider_bank_accounts;
create policy rider_bank_ins on public.rider_bank_accounts for insert to authenticated
  with check (public.has_permission('riders','edit') or public.has_permission('payroll','edit'));
drop policy if exists rider_bank_upd on public.rider_bank_accounts;
create policy rider_bank_upd on public.rider_bank_accounts for update to authenticated
  using (public.has_permission('riders','edit') or public.has_permission('payroll','edit'))
  with check (public.has_permission('riders','edit') or public.has_permission('payroll','edit'));
drop policy if exists rider_bank_del on public.rider_bank_accounts;
create policy rider_bank_del on public.rider_bank_accounts for delete to authenticated
  using (public.has_permission('riders','delete'));

grant select, insert, update, delete on public.rider_bank_accounts to authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant all on public.rider_bank_accounts to service_role;
  end if;
end $$;
