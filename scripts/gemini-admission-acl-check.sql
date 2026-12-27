
do $$
declare r text; permission text;
begin
  if not (select relrowsecurity from pg_class where oid = 'public.gemini_batch_admissions'::regclass) then
    raise exception 'admission RLS missing';
  end if;
  foreach r in array array['anon', 'authenticated'] loop
    foreach permission in array array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER'] loop
      if has_table_privilege(r, 'public.gemini_batch_admissions', permission) then
        raise exception 'unexpected admission permission for %: %', r, permission;
      end if;
    end loop;
  end loop;
  if exists (
    select 1 from pg_class c cross join lateral aclexplode(c.relacl) acl
    where c.oid = 'public.gemini_batch_admissions'::regclass and acl.grantee = 0
  ) then raise exception 'PUBLIC admission privilege'; end if;
  foreach permission in array array['UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER'] loop
    if has_table_privilege('service_role', 'public.gemini_batch_admissions', permission) then
      raise exception 'unexpected service role permission: %', permission;
    end if;
  end loop;
  if not has_table_privilege('service_role','public.gemini_batch_admissions','SELECT')
     or not has_table_privilege('service_role','public.gemini_batch_admissions','INSERT') then
    raise exception 'missing service permissions';
  end if;
end $$;
set role service_role;
insert into public.gemini_batch_admissions(job_id,tenant_kind,tenant_id,source_id,source_revision)
values ('bfb76906-5b2b-4bb4-817f-c58548d6acb4','server','dbe559bf-27b9-4c54-82db-df603f510079','344103c2-d3da-42a7-87c4-c6332680674b',repeat('a',64));
insert into public.gemini_batch_admissions(job_id,tenant_kind,tenant_id,source_id,source_revision)
values ('bfb76906-5b2b-4bb4-817f-c58548d6acb4','operator','dbe559bf-27b9-4c54-82db-df603f510079','344103c2-d3da-42a7-87c4-c6332680674b',repeat('b',64))
on conflict (job_id) do nothing;
do $$
begin
  if not exists (select 1 from public.gemini_batch_admissions where tenant_kind='server' and state='blocked_scope' and source_revision=repeat('a',64)) then
    raise exception 'duplicate rewrote metadata';
  end if;
end $$;
reset role;
