
-- Isolated CI database only. Simulate permissive legacy schema defaults.
create role anon;
create role authenticated;
create role service_role bypassrls;
alter default privileges in schema public grant all on tables to public, anon, authenticated, service_role;
