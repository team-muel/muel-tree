-- Proposed only. 004 is not applied in production. No legacy table touched.
-- Tree SQL scripts are manual, not CLI migrations; preserve rerun safety.
do $$
begin
  if not exists (
    select 1 from pg_constraint where conrelid = 'public.gemini_batch_admissions'::regclass
      and conname = 'gemini_batch_admissions_expiry_bound'
  ) then
    alter table public.gemini_batch_admissions
      add constraint gemini_batch_admissions_expiry_bound
      check (expires_at > created_at and expires_at <= created_at + interval '24 hours');
  end if;
end $$;
create index if not exists gemini_batch_admissions_expiry_idx
  on public.gemini_batch_admissions(expires_at, job_id);
