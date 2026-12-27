-- Operator-reviewed maintenance script. Dry-run by default; only the newly
-- proposed admission table is addressed. Never run against production until
-- 004/005, authority, retention schedule and execution role are approved.
\if :{?apply_retention}
\else
  \set apply_retention false
\endif
\if :apply_retention
  begin;
  set local lock_timeout = '2s';
  set local statement_timeout = '10s';
  with eligible as (
    select job_id from public.gemini_batch_admissions
    where expires_at <= statement_timestamp()
    order by expires_at, job_id
    limit 100
    for update skip locked
  ), deleted as (
    delete from public.gemini_batch_admissions as a using eligible
    where a.job_id = eligible.job_id and a.expires_at <= statement_timestamp()
    returning 1
  )
  select count(*) as deleted_metadata_rows from deleted;
  commit;
\else
  begin read only;
  set local statement_timeout = '10s';
  select count(*) as eligible_metadata_rows_next_chunk
  from (
    select 1 from public.gemini_batch_admissions
    where expires_at <= statement_timestamp()
    order by expires_at, job_id
    limit 100
  ) as eligible;
  rollback;
\endif
