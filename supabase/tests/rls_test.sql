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
select pg_temp.check((select count(*) from payroll_lines) = 1, 'rider sees only own approved line');
select pg_temp.check((select count(*) from payroll_periods) = 1, 'rider sees the approved month');
reset role;

rollback;
\echo 'ALL RLS TESTS PASSED'
