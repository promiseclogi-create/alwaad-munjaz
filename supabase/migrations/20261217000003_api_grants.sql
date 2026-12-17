-- =====================================================================
-- Explicit Data API grants.
-- Newer Supabase projects no longer grant table access to the API roles
-- automatically. Grants only open the door; RLS policies (has_permission)
-- still decide which rows each user can see or change.
-- Anonymous (signed-out) visitors get nothing.
-- =====================================================================
revoke all on all tables    in schema public from anon;
revoke all on all functions in schema public from anon;

grant usage on schema public to authenticated;
grant select, insert, update, delete on all tables in schema public to authenticated;
grant usage, select on all sequences in schema public to authenticated;
grant execute on all functions in schema public to authenticated;

-- server-side role used only by the admin-users edge function
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant usage on schema public to service_role;
    grant all on all tables in schema public to service_role;
    grant all on all sequences in schema public to service_role;
    grant execute on all functions in schema public to service_role;
    alter default privileges in schema public grant all on tables to service_role;
    alter default privileges in schema public grant all on sequences to service_role;
  end if;
end $$;

-- audit log is append-only via triggers/definer functions
revoke insert, update, delete, truncate on public.audit_logs from authenticated;
-- reference data managed by migrations only
revoke insert, update, delete on public.modules from authenticated;

-- future tables created by later migrations follow the same rule
alter default privileges in schema public grant select, insert, update, delete on tables to authenticated;
alter default privileges in schema public grant usage, select on sequences to authenticated;
alter default privileges in schema public grant execute on functions to authenticated;
alter default privileges in schema public revoke all on tables from anon;
alter default privileges in schema public revoke all on functions from anon;
