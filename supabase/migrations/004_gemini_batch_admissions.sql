-- Metadata-only P0 intake. No provider identifier, prompt, output, username,
-- Discord snowflake, credentials, or raw data. A row is NOT authorization.
create table if not exists public.gemini_batch_admissions (
  job_id uuid primary key,
  tenant_kind text not null check (tenant_kind in ('server', 'user', 'operator')),
  tenant_id uuid not null,
  source_id uuid not null,
  source_revision text not null check (source_revision ~ '^[0-9a-f]{64}$'),
  state text not null default 'blocked_scope' check (state = 'blocked_scope'),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '1 day')
);
alter table public.gemini_batch_admissions enable row level security;
revoke all on public.gemini_batch_admissions from public, anon, authenticated, service_role;
grant select, insert on public.gemini_batch_admissions to service_role;
-- Expiry blocks receipts; physical purge policy and worker are not activated
-- by this migration. Do not enable intake until retention is operationalized.
