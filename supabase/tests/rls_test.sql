-- RLS / permission tests. Run with scripts/test-db.sh (local PostgreSQL).
-- Uses obviously fake test identities; nothing here is company data.
\set ON_ERROR_STOP 1
begin;

-- test users
insert into auth.users(id, email) values
  ('00000000-0000-0000-0000-00000000000a','super@test.local'),
  ('00000000-0000-0000-0000-00000000000b','acct@test.local'),
  ('00000000-0000-0000-0000-00000000000c','rider1@test.local'),
  ('00000000-0000-0000-0000-00000000000d','rider2@test.local'),
  ('00000000-0000-0000-0000-00000000000e','ops@test.local');

update public.profiles set status='active', is_super_admin=true, account_type='admin'
 where id='00000000-0000-0000-0000-00000000000a';
update public.profiles set status='active', role_id=(select id from roles where key='accountant')
 where id='00000000-0000-0000-0000-00000000000b';
update public.profiles set status='active', account_type='rider', role_id=(select id from roles where key='rider')
 where id in ('00000000-0000-0000-0000-00000000000c','00000000-0000-0000-0000-00000000000d');
update public.profiles set status='active', role_id=(select id from roles where key='operations')
 where id='00000000-0000-0000-0000-00000000000e';

insert into public.riders(rider_code, full_name, profile_id) values
  ('TEST-R1','Test Rider One','00000000-0000-0000-0000-00000000000c'),
  ('TEST-R2','Test Rider Two','00000000-0000-0000-0000-00000000000d');

create or replace function pg_temp.as_user(u text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', u, true);
  execute 'set local role authenticated';
end $$;
create or replace function pg_temp.check(cond boolean, msg text) returns void language plpgsql as $$
begin
  if not cond then raise exception 'FAIL: %', msg; end if;
  raise notice 'ok  - %', msg;
end $$;

-- 1. rider sees only own record
select pg_temp.as_user('00000000-0000-0000-0000-00000000000c');
select pg_temp.check((select count(*) from riders) = 1, 'rider sees exactly one rider row');
select pg_temp.check((select rider_code from riders) = 'TEST-R1', 'rider sees own row');
select pg_temp.check((select count(*) from profiles) = 1, 'rider sees only own profile');
select pg_temp.check(not has_permission('payroll','view'), 'rider has no payroll module access');
select pg_temp.check((select count(*) from audit_logs) = 0, 'rider cannot read audit logs');
reset role;

-- 2. rider cannot change own permissions / role
select pg_temp.as_user('00000000-0000-0000-0000-00000000000c');
do $$ begin
  insert into user_permissions(user_id, module_key, action, granted)
  values ('00000000-0000-0000-0000-00000000000c','payroll','view',true);
  raise exception 'FAIL: rider inserted own permission';
exception when insufficient_privilege then raise notice 'ok  - rider cannot grant self permission';
end $$;
update profiles set is_super_admin = true where id = '00000000-0000-0000-0000-00000000000c';
reset role;
select pg_temp.check(not (select is_super_admin from profiles where id='00000000-0000-0000-0000-00000000000c'),
  'rider cannot make self super admin');

-- 3. accountant: finance yes, users no
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
select pg_temp.check(has_permission('payroll','create'), 'accountant can create payroll');
select pg_temp.check(not has_permission('users','view'), 'accountant cannot view users');
select pg_temp.check((select count(*) from riders) = 2, 'accountant can view riders');
do $$ begin
  insert into riders(rider_code, full_name) values ('X','X');
  raise exception 'FAIL: accountant created rider';
exception when insufficient_privilege then raise notice 'ok  - accountant cannot create riders';
end $$;
reset role;

-- 4. per-user override: revoke payroll.create from accountant
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
insert into user_permissions(user_id, module_key, action, granted)
values ('00000000-0000-0000-0000-00000000000b','payroll','create',false);
select pg_temp.check(not has_permission('payroll','create','00000000-0000-0000-0000-00000000000b'),
  'override revokes accountant payroll.create');
-- grant ops users.view as an override
insert into user_permissions(user_id, module_key, action, granted)
values ('00000000-0000-0000-0000-00000000000e','users','view',true);
select pg_temp.check(has_permission('users','view','00000000-0000-0000-0000-00000000000e'),
  'override grants ops users.view');
-- super admin cannot demote self
do $$ begin
  update profiles set is_super_admin=false where id='00000000-0000-0000-0000-00000000000a';
  raise exception 'FAIL: super admin demoted self';
exception when insufficient_privilege then raise notice 'ok  - super admin cannot demote self';
end $$;
-- deactivate rider 2
update profiles set status='inactive' where id='00000000-0000-0000-0000-00000000000d';
reset role;

-- 5. inactive rider sees nothing
select pg_temp.as_user('00000000-0000-0000-0000-00000000000d');
select pg_temp.check((select count(*) from riders) = 0, 'inactive rider sees no rider rows');
select pg_temp.check((select count(*) from my_permissions()) = 0, 'inactive rider has no permissions');
reset role;

-- 6. ops cannot change roles (only super admin)
select pg_temp.as_user('00000000-0000-0000-0000-00000000000e');
update roles set name_en = 'hacked' where key = 'operations';
reset role;
select pg_temp.check((select name_en from roles where key='operations') = 'Operations Manager',
  'non-super-admin cannot edit roles');

-- 7. audit trail exists and cannot be edited
select pg_temp.check((select count(*) from audit_logs where table_name='user_permissions') = 2,
  'permission changes are audited');
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
do $$ begin
  delete from audit_logs;
  raise exception 'FAIL: audit log deleted';
exception when insufficient_privilege then raise notice 'ok  - audit logs cannot be deleted';
end $$;
reset role;

-- 8. super admin effective permissions = all module actions
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
select pg_temp.check(
  (select count(*) from my_permissions()) = (select sum(cardinality(actions)) from modules),
  'super admin has every permission');
reset role;

-- 9. performance: riders see only their own rows; aggregates respect RLS
insert into rider_performance(rider_id, platform_id, work_date, orders_completed, actual_hours)
select r.id, (select id from delivery_platforms where code='hungerstation'), date '2026-12-01', 20, 8
  from riders r where r.rider_code in ('TEST-R1','TEST-R2');
select pg_temp.as_user('00000000-0000-0000-0000-00000000000c');
select pg_temp.check((select count(*) from rider_performance) = 1, 'rider sees only own performance');
select pg_temp.check((select count(*) from performance_by_rider('2026-12-01','2026-12-31')) = 1, 'rider aggregate limited to self');
do $$ begin
  insert into rider_performance(rider_id, platform_id, work_date, orders_completed)
  select id, (select id from delivery_platforms where code='hungerstation'), date '2026-12-02', 999 from riders limit 1;
  raise exception 'FAIL: rider inserted performance';
exception when insufficient_privilege then raise notice 'ok  - rider cannot insert performance';
end $$;
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000e');
select pg_temp.check((select sum(orders_completed) from performance_by_rider('2026-12-01','2026-12-31')) = 40, 'ops sees all performance');
select pg_temp.check((select orders_completed from performance_daily('2026-12-01','2026-12-31')) = 40, 'daily aggregate');
reset role;

-- 10. two-file daily import: orders file then hours file merge into one day
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
create temp table _imp as select
  (select id from delivery_platforms where code='hungerstation') as plat,
  (select id from riders where rider_code='TEST-R1') as r1,
  (select id from riders where rider_code='TEST-R2') as r2;
grant select on _imp to authenticated;
select pg_temp.check((select (import_performance('orders', plat, null,
    jsonb_build_array(jsonb_build_object('rider_id', r1, 'work_date', '2026-12-10', 'orders_completed', 15),
                      jsonb_build_object('rider_id', r2, 'work_date', '2026-12-10', 'orders_completed', 0)))->>'inserted')::int from _imp) = 2,
  'orders file inserts new days');
select pg_temp.check((select actual_hours is null from rider_performance p, _imp where p.rider_id = r1 and work_date = '2026-12-10'),
  'orders file leaves hours empty');
select pg_temp.check((select (import_performance('hours', plat, null,
    jsonb_build_array(jsonb_build_object('rider_id', r1, 'work_date', '2026-12-10', 'actual_hours', 9.5)))->>'filled')::int from _imp) = 1,
  'hours file completes the same day');
select pg_temp.check((select orders_completed = 15 and actual_hours = 9.5 from rider_performance p, _imp where p.rider_id = r1 and work_date = '2026-12-10'),
  'day has both orders and hours');
select pg_temp.check((select (import_performance('orders', plat, null,
    jsonb_build_array(jsonb_build_object('rider_id', r1, 'work_date', '2026-12-10', 'orders_completed', 15)))->>'unchanged')::int from _imp) = 1,
  're-importing same numbers changes nothing');
select pg_temp.check((select (import_performance('orders', plat, null,
    jsonb_build_array(jsonb_build_object('rider_id', r1, 'work_date', '2026-12-10', 'orders_completed', 99)))->>'conflicts')::int from _imp) = 1,
  'different numbers are reported, not overwritten');
select pg_temp.check((select orders_completed = 15 from rider_performance p, _imp where p.rider_id = r1 and work_date = '2026-12-10'),
  'saved value kept after conflict');
select pg_temp.check((select (import_performance('orders', plat, null,
    jsonb_build_array(jsonb_build_object('rider_id', r1, 'work_date', '2026-12-10', 'orders_completed', 16)), true)->>'replaced')::int from _imp) = 1,
  'explicit replace updates the value');
-- averages: rider 2 had 0 orders and no hours that day, so does not count as working
select pg_temp.check((select active_riders from performance_daily('2026-12-10','2026-12-10')) = 1,
  'riders with nothing that day are not counted as working');
select pg_temp.check((select days_worked from performance_by_rider('2026-12-10','2026-12-10') where rider_code = 'TEST-R2') = 0,
  'zero day not counted as a worked day');
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
do $$ begin
  perform import_performance('orders', (select plat from _imp), null, '[]'::jsonb);
  raise exception 'FAIL: accountant imported performance';
exception when insufficient_privilege then raise notice 'ok  - accountant cannot import performance';
end $$;
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000e');
select pg_temp.check((select last_orders_date = '2026-12-10' and last_hours_date = '2026-12-10' from performance_coverage((select plat from _imp))),
  'coverage shows latest imported day');
reset role;

-- 11. employees module
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
insert into employees(employee_code, full_name, national_id, passport_number, profile_id)
values ('EMP-T1', 'Test Employee', '2000000001', 'P1', '00000000-0000-0000-0000-00000000000e'),
       ('EMP-T2', 'Other Employee', null, null, null);
do $$ begin
  insert into employees(employee_code, full_name, passport_number) values ('EMP-T3', 'Dup', 'P1');
  raise exception 'FAIL: duplicate passport accepted';
exception when unique_violation then raise notice 'ok  - duplicate passport rejected';
end $$;
do $$ begin
  insert into employees(employee_code, full_name, national_id) values ('EMP-T4', 'Bad', '12345');
  raise exception 'FAIL: invalid iqama accepted';
exception when check_violation then raise notice 'ok  - invalid iqama rejected';
end $$;
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
select pg_temp.check((select count(*) from employees where employee_code like 'EMP-T%') = 2, 'accountant can view employees');
do $$ begin
  insert into employees(employee_code, full_name) values ('EMP-X', 'x');
  raise exception 'FAIL: accountant created employee';
exception when insufficient_privilege then raise notice 'ok  - accountant cannot create employees';
end $$;
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000c');
select pg_temp.check((select count(*) from employees) = 0, 'rider cannot see employees');
reset role;

-- 12. payroll: table lookup, distance bands, calculation, approval lock, rider visibility
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
insert into salary_systems (code, name_ar, name_en, uses_distance) values ('t_flat','ث','Flat test', false), ('t_dist','م','Distance test', true);
insert into salary_bands (system_id, sort_order, name_ar, name_en, min_km, max_km, max_inclusive)
select id, 0, 'a', 'All', null::numeric, null::numeric, false from salary_systems where code = 't_flat'
union all select id, 0, 'a', '<5', null, 5, false from salary_systems where code = 't_dist'
union all select id, 1, 'b', '5-6', 5, 6, true from salary_systems where code = 't_dist'
union all select id, 2, 'c', '>6', 6, null, false from salary_systems where code = 't_dist';
-- flat: 1..3 orders = 10 each, then +12 per order (row 3 -> 4 jump)
insert into salary_table_rows select b.id, v.o, v.a from salary_bands b join salary_systems s on s.id = b.system_id,
  (values (1,10),(2,20),(3,30),(4,42),(5,54)) v(o,a) where s.code = 't_flat';
insert into salary_table_rows select b.id, v.o, v.a * (b.sort_order + 1) from salary_bands b join salary_systems s on s.id = b.system_id,
  (values (1,1),(2,2),(3,3)) v(o,a) where s.code = 't_dist';
select pg_temp.check(salary_amount((select b.id from salary_bands b join salary_systems s on s.id=b.system_id where s.code='t_flat'), 4) = 42, 'table lookup');
select pg_temp.check(salary_amount((select b.id from salary_bands b join salary_systems s on s.id=b.system_id where s.code='t_flat'), 8) = 90, 'above last row continues last step');
select pg_temp.check((select name_en from salary_bands where id = salary_band_for((select id from salary_systems where code='t_dist'), 4.99)) = '<5', 'band below 5');
select pg_temp.check((select name_en from salary_bands where id = salary_band_for((select id from salary_systems where code='t_dist'), 5)) = '5-6', 'exactly 5 km is middle band');
select pg_temp.check((select name_en from salary_bands where id = salary_band_for((select id from salary_systems where code='t_dist'), 6)) = '5-6', 'exactly 6 km is middle band');
select pg_temp.check((select name_en from salary_bands where id = salary_band_for((select id from salary_systems where code='t_dist'), 6.01)) = '>6', 'above 6 km');
insert into rider_salary_assignments (rider_id, system_id, effective_from)
select (select id from riders where rider_code='TEST-R1'), id, date '2026-01-01' from salary_systems where code = 't_flat'
union all select (select id from riders where rider_code='TEST-R2'), id, '2026-01-01' from salary_systems where code = 't_dist';
insert into rider_performance (rider_id, platform_id, work_date, orders_completed)
select id, (select id from delivery_platforms where code='hungerstation'), '2026-11-05', 2 from riders where rider_code in ('TEST-R1','TEST-R2');
insert into payroll_periods (month) values ('2026-11-01');
select pg_temp.check((select (calculate_payroll((select id from payroll_periods where month='2026-11-01'))->>'issues')::int) = 1, 'distance rider flagged until distance entered');
select pg_temp.check((select base_amount from payroll_lines l join riders r on r.id=l.rider_id where r.rider_code='TEST-R1') = 20, 'flat system amount');
do $$ begin
  perform approve_payroll((select id from payroll_periods where month='2026-11-01'));
  raise exception 'FAIL: approved with issues';
exception when raise_exception then
  if sqlerrm like 'FAIL%' then raise; end if; raise notice 'ok  - cannot approve with unresolved riders';
end $$;
update payroll_lines set avg_distance_km = 6.5 where rider_id = (select id from riders where rider_code='TEST-R2');
select pg_temp.check((select status from payroll_periods where month='2026-11-01') = 'draft', 'editing a line sends the month back to draft');
select pg_temp.check((select (calculate_payroll((select id from payroll_periods where month='2026-11-01'))->>'issues')::int) = 0, 'recalculated without issues');
select pg_temp.check((select base_amount from payroll_lines l join riders r on r.id=l.rider_id where r.rider_code='TEST-R2') = 6, 'distance band amount');
reset role;
-- rider cannot see draft lines
select pg_temp.as_user('00000000-0000-0000-0000-00000000000c');
select pg_temp.check((select count(*) from payroll_lines) = 0, 'rider sees no payroll before approval');
reset role;
-- accountant can calculate but not approve
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
do $$ begin
  perform approve_payroll((select id from payroll_periods where month='2026-11-01'));
  raise exception 'FAIL: accountant approved payroll';
exception when insufficient_privilege then raise notice 'ok  - accountant cannot approve payroll';
end $$;
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
select approve_payroll((select id from payroll_periods where month='2026-11-01'));
select pg_temp.check((select status from payroll_periods where month='2026-11-01') = 'approved', 'super admin approves');
do $$ begin
  update payroll_lines set additions = 100 where rider_id = (select id from riders where rider_code='TEST-R1');
  raise exception 'FAIL: edited approved payroll';
exception when raise_exception then
  if sqlerrm like 'FAIL%' then raise; end if; raise notice 'ok  - approved payroll is locked';
end $$;
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000c');
select pg_temp.check((select count(*) from payroll_lines) = 0, 'approved month: rider sees nothing until finalized');
select pg_temp.check((select count(*) from payroll_periods) = 0, 'approved month hidden until finalized');
reset role;

-- 13. adjustments, exemptions, uploaded orders, caps
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
update salary_systems set exempt_categories = '{car_rent,fuel}', overflow_rule = 'cap' where code = 't_flat';
insert into payroll_periods (month) values ('2026-10-01');
insert into payroll_lines (period_id, rider_id, orders_override)
select (select id from payroll_periods where month='2026-10-01'), id, 9 from riders where rider_code = 'TEST-R1';
select calculate_payroll((select id from payroll_periods where month='2026-10-01'));
select pg_temp.check((select base_amount = 54 and warning like 'capped%' and orders = 9 from payroll_lines l join riders r on r.id=l.rider_id
  where r.rider_code='TEST-R1' and l.period_id = (select id from payroll_periods where month='2026-10-01')), 'uploaded orders used, capped at last row');
insert into payroll_adjustments (line_id, kind, category, amount)
select l.id, v.k, v.c, v.a from payroll_lines l join riders r on r.id=l.rider_id,
  (values ('bonus','bonus',100),('deduction','car_rent',300),('deduction','fuel',50),('deduction','traffic fine',20)) v(k,c,a)
 where r.rider_code='TEST-R1' and l.period_id = (select id from payroll_periods where month='2026-10-01');
select pg_temp.check((select additions = 100 and deductions = 20 and net_amount = 134 from payroll_lines l join riders r on r.id=l.rider_id
  where r.rider_code='TEST-R1' and l.period_id = (select id from payroll_periods where month='2026-10-01')), 'exempt system: car rent and fuel waived, other deductions charged');
select pg_temp.check((select count(*) from payroll_adjustments where waived) = 2, 'waived deductions are kept and marked');
select pg_temp.check((select status from payroll_periods where month='2026-10-01') = 'draft', 'adjustments send month back to draft');
update salary_systems set exempt_categories = '{}' where code = 't_flat';
select calculate_payroll((select id from payroll_periods where month='2026-10-01'));
select pg_temp.check((select deductions = 370 from payroll_lines l join riders r on r.id=l.rider_id
  where r.rider_code='TEST-R1' and l.period_id = (select id from payroll_periods where month='2026-10-01')), 'non-exempt system pays car rent and fuel');
reset role;

-- 14. salary statements: finalize, signatures, transfer status, rider view
select pg_temp.as_user('00000000-0000-0000-0000-00000000000c');
select pg_temp.check((select count(*) from my_payroll_statements()) = 0, 'approved but not finalized: rider sees nothing');
select pg_temp.check((select count(*) from payroll_lines) = 0, 'not finalized: no line visible');
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
do $$ begin
  perform release_payroll_statements(array(select id from payroll_lines), true);
  raise exception 'FAIL: accountant finalized';
exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'ok  - finalizing needs payroll approve'; end $$;
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
do $$ begin
  perform release_payroll_statements(array(select l.id from payroll_lines l join payroll_periods p on p.id=l.period_id where p.month='2026-10-01'), true);
  raise exception 'FAIL: finalized draft month';
exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'ok  - no finalize before approval'; end $$;
select pg_temp.check(release_payroll_statements(array(select l.id from payroll_lines l join riders r on r.id=l.rider_id join payroll_periods p on p.id=l.period_id where p.month='2026-11-01' and r.rider_code='TEST-R1'), true) = 1, 'admin finalizes one statement');
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000d');
select pg_temp.check((select count(*) from my_payroll_statements()) = 0, 'other rider still sees nothing');
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000c');
select pg_temp.check((select count(*) from my_payroll_statements()) = 1, 'rider lists own approved statement');
select pg_temp.check((select payroll_statement((select line_id from my_payroll_statements()))->>'rider_code') = 'TEST-R1', 'rider opens own statement');
select sign_payroll_statement((select line_id from my_payroll_statements()), 'rider', 'data:image/png;base64,' || repeat('A', 300));
select pg_temp.check((select rider_signed from my_payroll_statements()), 'rider signature saved');
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
do $$ begin
  perform release_payroll_statements(array(select l.id from payroll_lines l join riders r on r.id=l.rider_id join payroll_periods p on p.id=l.period_id where p.month='2026-11-01' and r.rider_code='TEST-R1'), false);
  raise exception 'FAIL: took back signed statement';
exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'ok  - signed statement cannot be taken back'; end $$;
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000c');
do $$ begin
  perform sign_payroll_statement((select line_id from my_payroll_statements()), 'rider', 'data:image/png;base64,' || repeat('B', 300));
  raise exception 'FAIL: signed twice';
exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'ok  - a signature cannot be replaced'; end $$;
do $$ begin
  perform sign_payroll_statement((select line_id from my_payroll_statements()), 'admin', 'data:image/png;base64,' || repeat('B', 300));
  raise exception 'FAIL: rider signed as admin';
exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'ok  - rider cannot sign as admin'; end $$;
do $$ begin
  perform set_payroll_transfer(array[(select line_id from my_payroll_statements())], true);
  raise exception 'FAIL: rider set transfer';
exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'ok  - rider cannot set transfer status'; end $$;
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000d');
do $$ begin
  perform payroll_statement((select l.id from payroll_lines l join riders r on r.id=l.rider_id join payroll_periods p on p.id=l.period_id
                              where r.rider_code='TEST-R1' and p.month='2026-11-01'));
  raise exception 'FAIL: other rider opened statement';
exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'ok  - rider cannot open another rider''s statement'; end $$;
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
do $$ begin
  update payroll_lines set transfer_status = 'transferred';
  raise exception 'FAIL: direct transfer update';
exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'ok  - transfer status only through the function'; end $$;
do $$ begin
  insert into payroll_signatures (line_id, signer_role, image, signed_by) select id, 'admin', 'data:image/png;base64,xx', '00000000-0000-0000-0000-00000000000b' from payroll_lines limit 1;
  raise exception 'FAIL: direct signature insert';
exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'ok  - signatures only through the function'; end $$;
do $$ begin
  perform sign_payroll_statement((select l.id from payroll_lines l join payroll_periods p on p.id=l.period_id where p.month='2026-11-01' limit 1), 'admin', 'data:image/png;base64,' || repeat('B', 300));
  raise exception 'FAIL: accountant verified';
exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'ok  - verifying needs payroll approve'; end $$;
select pg_temp.check(set_payroll_transfer(array(select l.id from payroll_lines l join payroll_periods p on p.id=l.period_id where p.month='2026-11-01'), true, 'bank') = 2, 'accountant records transfer');
select pg_temp.check((select bool_and(transfer_status='transferred' and transferred_at is not null and base_amount is not null) from payroll_lines l join payroll_periods p on p.id=l.period_id where p.month='2026-11-01'), 'transfer saved, amounts unchanged');
do $$ begin
  perform set_payroll_transfer(array(select l.id from payroll_lines l join payroll_periods p on p.id=l.period_id where p.month='2026-10-01'), true);
  raise exception 'FAIL: transfer on draft month';
exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'ok  - no transfer before approval'; end $$;
do $$ begin
  update payroll_lines set notes = 'x' where period_id = (select id from payroll_periods where month='2026-11-01');
  raise exception 'FAIL: approved line edited';
exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'ok  - approved lines still locked'; end $$;
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
select sign_payroll_statement(l.id, 'admin', 'data:image/png;base64,' || repeat('C', 300))
  from payroll_lines l join riders r on r.id=l.rider_id join payroll_periods p on p.id=l.period_id where r.rider_code='TEST-R1' and p.month='2026-11-01';
select pg_temp.check((select count(*) from payroll_signature_flags((select id from payroll_periods where month='2026-11-01')) where rider_signed_at is not null and admin_signed_at is not null) = 1, 'admin verifies after rider signed');
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000c');
select pg_temp.check((select transfer_status = 'transferred' and admin_signed from my_payroll_statements()), 'rider sees transfer and verification');
select pg_temp.check((select jsonb_typeof(payroll_statement((select line_id from my_payroll_statements()))->'signatures'->'admin') = 'object'), 'rider sees the admin signature');
reset role;

-- 15. a rider's first system also covers earlier months
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
insert into riders (rider_code, full_name) values ('TEST-R3', 'Test Rider Three');
insert into rider_salary_assignments (rider_id, system_id, effective_from)
select (select id from riders where rider_code='TEST-R3'), id, date '2026-12-01' from salary_systems where code = 't_flat';
insert into payroll_periods (month) values ('2026-09-01');
insert into payroll_lines (period_id, rider_id, orders_override)
select (select id from payroll_periods where month='2026-09-01'), id, 3 from riders where rider_code = 'TEST-R3';
select calculate_payroll((select id from payroll_periods where month='2026-09-01'));
select pg_temp.check((select system_id is not null and base_amount is not null and issue is null from payroll_lines l join riders r on r.id=l.rider_id
  where r.rider_code='TEST-R3' and l.period_id = (select id from payroll_periods where month='2026-09-01')), 'first system applies to months before it was set');
reset role;

-- 16. approve selected riders
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
insert into payroll_periods (month) values ('2026-08-01');
insert into payroll_lines (period_id, rider_id, orders_override)
select (select id from payroll_periods where month='2026-08-01'), id, 4 from riders where rider_code in ('TEST-R1','TEST-R3');
select calculate_payroll((select id from payroll_periods where month='2026-08-01'));
select pg_temp.check(approve_payroll_lines(array(select l.id from payroll_lines l join riders r on r.id=l.rider_id join payroll_periods p on p.id=l.period_id where p.month='2026-08-01' and r.rider_code='TEST-R1'), true) = 1, 'approve one rider');
do $$ begin
  update payroll_lines set notes = 'x' where id = (select l.id from payroll_lines l join riders r on r.id=l.rider_id join payroll_periods p on p.id=l.period_id where p.month='2026-08-01' and r.rider_code='TEST-R1');
  raise exception 'FAIL: approved rider edited';
exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'ok  - approved rider is locked'; end $$;
do $$ begin
  insert into payroll_adjustments (line_id, kind, category, amount) select l.id, 'bonus', 'bonus', 5 from payroll_lines l join riders r on r.id=l.rider_id join payroll_periods p on p.id=l.period_id where p.month='2026-08-01' and r.rider_code='TEST-R1';
  raise exception 'FAIL: bonus on approved rider';
exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'ok  - no bonus on approved rider'; end $$;
update payroll_lines set notes = 'still open' where id = (select l.id from payroll_lines l join riders r on r.id=l.rider_id join payroll_periods p on p.id=l.period_id where p.month='2026-08-01' and r.rider_code='TEST-R3');
select pg_temp.check((select l.notes from payroll_lines l join riders r on r.id=l.rider_id join payroll_periods p on p.id=l.period_id where p.month='2026-08-01' and r.rider_code='TEST-R3') = 'still open', 'other riders stay editable');
select calculate_payroll((select id from payroll_periods where month='2026-08-01'));
select pg_temp.check(release_payroll_statements(array(select l.id from payroll_lines l join riders r on r.id=l.rider_id join payroll_periods p on p.id=l.period_id where p.month='2026-08-01' and r.rider_code='TEST-R1'), true) = 1, 'finalize approved rider in an open month');
do $$ begin
  perform release_payroll_statements(array(select l.id from payroll_lines l join riders r on r.id=l.rider_id join payroll_periods p on p.id=l.period_id where p.month='2026-08-01' and r.rider_code='TEST-R3'), true);
  raise exception 'FAIL: finalized unapproved rider';
exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'ok  - unapproved rider cannot be finalized'; end $$;
do $$ begin
  perform approve_payroll_lines(array(select l.id from payroll_lines l join riders r on r.id=l.rider_id join payroll_periods p on p.id=l.period_id where p.month='2026-08-01' and r.rider_code='TEST-R1'), false);
  raise exception 'FAIL: unapproved finalized';
exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'ok  - finalized rider cannot be unapproved'; end $$;
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
do $$ begin
  perform approve_payroll_lines(array(select id from payroll_lines), true);
  raise exception 'FAIL: accountant approved';
exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'ok  - approving riders needs payroll approve'; end $$;
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000c');
select pg_temp.check((select count(*) from my_payroll_statements() where month = '2026-08-01') = 1, 'rider sees statement approved alone');
select pg_temp.check((select count(*) from payroll_periods where month = '2026-08-01') = 1, 'rider sees that month');
reset role;

-- 17. finance: ledger, advances, reports, permissions
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
insert into finance_accounts (name, kind, opening_balance, opening_date) values ('Test bank', 'bank', 1000, '2026-07-01');
insert into income (income_date, category_id, amount, status, received_date, account_id)
select '2026-07-05', (select id from finance_categories where kind='income' order by sort_order limit 1), 500, 'received', '2026-07-06', (select id from finance_accounts where name='Test bank');
insert into income (income_date, category_id, amount, status, due_date)
select '2026-07-10', (select id from finance_categories where kind='income' order by sort_order limit 1), 300, 'outstanding', '2026-08-10';
insert into expenses (expense_date, category_id, amount, status, paid_date, account_id, is_recurring, recur_every)
select '2026-07-03', (select id from finance_categories where kind='expense' order by sort_order limit 1), 200, 'paid', '2026-07-03', (select id from finance_accounts where name='Test bank'), true, 'monthly';
select pg_temp.check((select balance from account_balances() where name='Test bank') = 1300, 'balance = opening + received income - paid expense');
select pg_temp.check((select count(*) from financial_transactions where source_type='income') = 1, 'outstanding income is not cash yet');
update income set status = 'received', received_date = '2026-08-12', account_id = (select id from finance_accounts where name='Test bank') where amount = 300;
select pg_temp.check((select balance from account_balances() where name='Test bank') = 1600, 'receiving income adds to the balance');
select repeat_expense((select id from expenses where amount = 200 and repeated_from is null));
select pg_temp.check((select status = 'unpaid' and expense_date = '2026-08-03' from expenses where repeated_from is not null), 'recurring copy is next month and unpaid');
insert into advances (person_type, rider_id, amount, issue_date, account_id)
select 'rider', id, 400, '2026-07-15', (select id from finance_accounts where name='Test bank') from riders where rider_code='TEST-R1';
insert into advance_repayments (advance_id, paid_date, amount, method, account_id)
select id, '2026-07-30', 150, 'cash', (select id from finance_accounts where name='Test bank') from advances;
insert into advance_repayments (advance_id, paid_date, amount, method) select id, '2026-08-30', 100, 'salary' from advances;
select pg_temp.check((select remaining from advance_balances) = 150, 'partial repayments reduce the remaining balance');
select pg_temp.check((select balance from account_balances() where name='Test bank') = 1350, 'advance out, cash repayment in, salary repayment not cash');
do $$ begin
  insert into advance_repayments (advance_id, paid_date, amount) select id, '2026-09-01', 151 from advances;
  raise exception 'FAIL: overpaid';
exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'ok  - cannot repay more than remaining'; end $$;
select pg_temp.check((select income = 800 and expenses = 200 from profit_loss_monthly('2026-07-01','2026-07-31')), 'profit and loss by record date');
select pg_temp.check((select money_in = 1650 and money_out = 600 from cash_flow_monthly('2026-07-01','2026-07-31')), 'cash flow for the month');
do $$ begin
  insert into financial_transactions (txn_date, direction, amount, source_type, source_id) values (current_date, 'in', 1, 'income', gen_random_uuid());
  raise exception 'FAIL: wrote ledger directly';
exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'ok  - the ledger cannot be written directly'; end $$;
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
select pg_temp.check((select count(*) from income) = 2, 'accountant sees income');
do $$ begin
  delete from income;
  if (select count(*) from income) > 0 then raise notice 'ok  - accountant cannot delete income'; else raise exception 'FAIL: accountant deleted income'; end if;
end $$;
do $$ begin
  insert into finance_accounts (name) values ('x');
  raise exception 'FAIL: accountant created account';
exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'ok  - money accounts need settings edit'; end $$;
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000c');
select pg_temp.check((select count(*) from advance_balances) = 1 and (select count(*) from advance_repayments) = 2, 'rider sees own advance and repayments');
select pg_temp.check((select count(*) from income) = 0 and (select count(*) from financial_transactions) = 0, 'rider sees no company money');
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000d');
select pg_temp.check((select count(*) from advance_balances) = 0, 'other rider sees no advance');
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
select pg_temp.check((select count(*) from financial_transactions where source_type='payroll') = 2, 'transferred salaries are money out');
reset role;

-- 18. delete a payroll month (super admin, typed confirmation)
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
do $$ begin
  perform delete_payroll_month((select id from payroll_periods where month='2026-11-01'), '2026-11');
  raise exception 'FAIL: accountant deleted month';
exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'ok  - only super admin deletes a month'; end $$;
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
do $$ begin
  perform delete_payroll_month((select id from payroll_periods where month='2026-11-01'), '2026-10');
  raise exception 'FAIL: wrong confirmation accepted';
exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'ok  - wrong confirmation refused'; end $$;
select pg_temp.check((delete_payroll_month((select id from payroll_periods where month='2026-11-01'), '2026-11')->>'signatures')::int = 2, 'approved, signed month deleted');
select pg_temp.check(not exists (select 1 from payroll_periods where month='2026-11-01'), 'month gone');
select pg_temp.check((select count(*) from financial_transactions where source_type='payroll') = 0, 'its salary money-out entries gone');
select pg_temp.check(exists (select 1 from audit_logs where action='delete_payroll_month'), 'deletion is in the audit log');
reset role;

-- 19. delete uploaded files
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
insert into import_history (id, kind, file_name, status, column_mapping) values
  ('00000000-0000-0000-0000-0000000000f1', 'performance', 'orders.csv', 'imported',
   jsonb_build_object('orders', jsonb_build_object('rider','Rider Id'), 'hours', null, 'platform_id', (select id from delivery_platforms where code='hungerstation'), 'report_date', '2026-06-10'));
select import_performance('orders', (select id from delivery_platforms where code='hungerstation'), '00000000-0000-0000-0000-0000000000f1',
  jsonb_build_array(jsonb_build_object('rider_id', (select id from riders where rider_code='TEST-R1'), 'work_date', '2026-06-10', 'orders_completed', 12)));
select import_performance('hours', (select id from delivery_platforms where code='hungerstation'), null,
  jsonb_build_array(jsonb_build_object('rider_id', (select id from riders where rider_code='TEST-R1'), 'work_date', '2026-06-10', 'actual_hours', 8)));
select delete_import('00000000-0000-0000-0000-0000000000f1');
select pg_temp.check((select orders_completed is null and actual_hours = 8 from rider_performance where work_date='2026-06-10'), 'deleting the orders file keeps that day''s hours');
select pg_temp.check((select status from import_history where id='00000000-0000-0000-0000-0000000000f1') = 'cancelled', 'file marked deleted');
do $$ begin
  perform delete_import('00000000-0000-0000-0000-0000000000f1');
  raise exception 'FAIL: deleted twice';
exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'ok  - a file is deleted once'; end $$;
insert into import_history (id, kind, file_name, status, column_mapping) values
  ('00000000-0000-0000-0000-0000000000f2', 'other', 'payroll.xlsx', 'imported', jsonb_build_object('payroll_month', '2026-08-01', 'columns', '[{"role":"distance"}]'::jsonb));
update payroll_lines set upload_import_id = '00000000-0000-0000-0000-0000000000f2', orders_override = 9, avg_distance_km = 5
 where period_id = (select id from payroll_periods where month='2026-08-01') and approved_at is null;
insert into payroll_adjustments (line_id, kind, category, amount, source, import_id)
select id, 'deduction', 'fuel', 30, 'file', '00000000-0000-0000-0000-0000000000f2' from payroll_lines where period_id = (select id from payroll_periods where month='2026-08-01') and approved_at is null;
select pg_temp.check((delete_import('00000000-0000-0000-0000-0000000000f2')->>'rows')::int = (select count(*) from payroll_lines where period_id = (select id from payroll_periods where month='2026-08-01') and approved_at is null), 'payroll file removed from open riders');
select pg_temp.check((select bool_and(orders_override is null and avg_distance_km is null and deductions = 0) from payroll_lines
  where period_id = (select id from payroll_periods where month='2026-08-01') and approved_at is null), 'its orders, distance and deductions are gone');
select pg_temp.check((select approved_at is not null from payroll_lines l join riders r on r.id=l.rider_id where r.rider_code='TEST-R1' and period_id = (select id from payroll_periods where month='2026-08-01')), 'approved rider untouched');
insert into import_history (id, kind, file_name, status) values ('00000000-0000-0000-0000-0000000000f3', 'riders', 'riders.xlsx', 'imported');
do $$ begin
  perform delete_import('00000000-0000-0000-0000-0000000000f3');
  raise exception 'FAIL: rider list deleted';
exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'ok  - rider list cannot be deleted'; end $$;
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000c');
do $$ begin
  perform delete_import('00000000-0000-0000-0000-0000000000f2');
  raise exception 'FAIL: rider deleted import';
exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'ok  - rider cannot delete files'; end $$;
reset role;

rollback;
\echo 'ALL RLS TESTS PASSED'
