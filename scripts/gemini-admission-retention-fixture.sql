-- Disposable PostgreSQL CI only. Seed expired and fresh admissions and unrelated legacy sentinel.
create table public.gemini_operations (id integer primary key, prompt text not null);
insert into public.gemini_operations values(1, 'legacy-fixture-never-modified');
insert into public.gemini_batch_admissions(job_id,tenant_kind,tenant_id,source_id,source_revision,created_at,expires_at)
select gen_random_uuid(),'operator',gen_random_uuid(),gen_random_uuid(),repeat('c',64),now()-interval '48 hours',now()-interval '24 hours'
from generate_series(1,105);
insert into public.gemini_batch_admissions(job_id,tenant_kind,tenant_id,source_id,source_revision)
select gen_random_uuid(),'operator',gen_random_uuid(),gen_random_uuid(),repeat('d',64)
from generate_series(1,2);
do $$
begin
  begin
    insert into public.gemini_batch_admissions(job_id,tenant_kind,tenant_id,source_id,source_revision,created_at,expires_at)
    values(gen_random_uuid(),'operator',gen_random_uuid(),gen_random_uuid(),repeat('e',64),now(),now()+interval '25 hours');
    raise exception 'overlong retention incorrectly accepted';
  exception when check_violation then null;
  end;
end $$;
