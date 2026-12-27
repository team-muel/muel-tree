-- psql variable substitution is outside DO quote; expected count stored in transaction-local config.
begin;
select set_config('test.expected_expired', :'remaining', true);
do $$
declare expired_count integer; fresh_count integer;
begin
  select count(*) into expired_count from public.gemini_batch_admissions where expires_at <= now();
  select count(*) into fresh_count from public.gemini_batch_admissions where expires_at > now();
  if expired_count <> current_setting('test.expected_expired')::integer then
    raise exception 'wrong expired count: %', expired_count;
  end if;
  if fresh_count <> 3 then raise exception 'fresh scope receipts changed: %', fresh_count; end if;
  if not exists(select 1 from public.gemini_operations where id=1 and prompt='legacy-fixture-never-modified')
    or (select count(*) from public.gemini_operations)<>1 then raise exception 'legacy sentinel changed'; end if;
end $$;
rollback;
