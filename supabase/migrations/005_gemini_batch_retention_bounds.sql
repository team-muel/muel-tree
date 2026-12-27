-- Proposed only. 004 is not applied in production. No legacy table touched.
alter table public.gemini_batch_admissions
  add constraint gemini_batch_admissions_expiry_bound
  check (expires_at > created_at and expires_at <= created_at + interval '24 hours');
create index if not exists gemini_batch_admissions_expiry_idx
  on public.gemini_batch_admissions(expires_at, job_id);
