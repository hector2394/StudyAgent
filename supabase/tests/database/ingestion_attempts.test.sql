begin;
select plan(36);

-- Use a disposable queue so no claim can take work from a developer's session.
do $$
begin
  if exists (select 1 from public.ingestion_jobs) then
    raise exception 'Run the ingestion tests against an empty local queue';
  end if;
end $$;

select is(
  has_function_privilege(role_name::name, signature, 'EXECUTE'),
  allowed,
  format('%s may execute %s = %s', role_name, signature, allowed)
)
from (values ('anon', false), ('authenticated', false), ('service_role', true))
  as callers(role_name, allowed)
cross join (values
  ('public.claim_ingestion_attempt(text)'),
  ('public.publish_ingestion_attempt(uuid,text,integer,jsonb,integer)'),
  ('public.retry_ingestion_attempt(uuid,text,integer,text,integer)')
) as worker(signature);

\set owner '13000000-0000-4000-8000-000000000001'
\set doc '23000000-0000-4000-8000-000000000001'
\set job '33000000-0000-4000-8000-000000000001'

insert into auth.users (id, email) values (:'owner', 'worker@example.invalid');
insert into public.documents (id, user_id, title, storage_path, size_bytes)
values (:'doc', :'owner', 'Sample', :'owner' || '/' || :'doc' || '.pdf', 100);
insert into public.ingestion_jobs (id, user_id, document_id, max_attempts)
values (:'job', :'owner', :'doc', 2);
insert into public.chunks (document_id, user_id, content, chunk_index, embedding)
values (:'doc', :'owner', 'previous', 0, array_fill(1::real, array[1536])::vector);

create temporary view replacement as
select jsonb_build_array(
  jsonb_build_object('content', 'first', 'page_number', 1, 'embedding', v, 'chunk_index', 99),
  jsonb_build_object('content', 'second', 'page_number', 4, 'embedding', v)
) as payload
from (select to_jsonb(array_fill(1, array[1536]))::text as v) as fixture;
grant select on replacement to service_role;
set local role service_role;

select is((select attempts from public.claim_ingestion_attempt('one')), 1, 'first attempt');
select is((select status from public.documents where id = :'doc'), 'ingesting', 'claim updates document');
select is_empty($$select * from public.claim_ingestion_attempt('two')$$, 'active job stays locked');
update public.ingestion_jobs set locked_at = now() - interval '16 minutes' where id = :'job';
select is((select attempts from public.claim_ingestion_attempt('two')), 2, 'reclaim advances the attempt');

select throws_ok(
  format('select public.publish_ingestion_attempt(%L, %L, 1, payload, 4) from replacement', :'job', 'two'),
  'P0001', 'Inactive ingestion attempt', 'reject a stale attempt even with the current worker ID'
);
select throws_ok(
  format('select public.retry_ingestion_attempt(%L, %L, 2, %L, 60)', :'job', 'one', 'late'),
  'P0001', 'Inactive ingestion attempt', 'reject a different worker even with the current attempt'
);
select is((select locked_by from public.ingestion_jobs where id = :'job'), 'two', 'second claim survives');

select throws_ok(
  format('select public.publish_ingestion_attempt(%L, %L, 2, payload #- %L, 4) from replacement',
         :'job', 'two', '{1,content}'),
  '23502', null, 'reject a malformed second chunk'
);
select results_eq(
  format('select content from public.chunks where document_id = %L', :'doc'),
  array['previous'], 'rollback restores the old chunks and removes any partial replacement'
);
select is((select status from public.documents where id = :'doc'), 'ingesting', 'ready status rolled back');
select is((select status from public.ingestion_jobs where id = :'job'), 'processing', 'claim still active');

select public.publish_ingestion_attempt(:'job', 'two', 2, payload, 4) from replacement;
select results_eq(
  format('select chunk_index, page_number, content from public.chunks
          where document_id = %L and user_id = %L order by chunk_index', :'doc', :'owner'),
  $$values (0, 1, 'first'::text), (1, 4, 'second'::text)$$, 'complete ordered replacement for the owner'
);
select is((select status from public.documents where id = :'doc' and page_count = 4), 'ready', 'document ready');
select is((select status from public.ingestion_jobs where id = :'job' and locked_by is null),
          'completed', 'job completed and unlocked');
select throws_ok(
  format('select public.retry_ingestion_attempt(%L, %L, 2, %L, 60)', :'job', 'two', 'late'),
  'P0001', 'Inactive ingestion attempt', 'lost acknowledgement cannot reopen a finished job'
);

-- Reset the fixture to the point just before the second worker times out.
update public.ingestion_jobs
set status = 'processing', locked_by = 'two', locked_at = now() - interval '16 minutes'
where id = :'job';
select is((select terminal from public.claim_ingestion_attempt('three')), true, 'timeout ends the job');
select is((select attempts from public.ingestion_jobs where id = :'job' and status = 'failed'), 2,
          'a timeout cannot exceed the attempt budget');
select is((select status from public.documents where id = :'doc'), 'error', 'timeout sets document error');
select is_empty($$select * from public.claim_ingestion_attempt('four')$$, 'no more work');
select is(
  (select count(*) from public.trace_events
   where user_id = :'owner' and stage = 'ingestion' and status = 'error'
     and error_code = 'ingestion_attempts_exhausted' and latency_ms is null),
  1::bigint, 'count the terminal timeout once without inventing a processing time'
);

-- Compare an ordinary failure with one remaining retry.
update public.ingestion_jobs
set status = 'processing', locked_by = 'two', locked_at = now(), max_attempts = 3
where id = :'job';
select is((select retry_scheduled from public.retry_ingestion_attempt(:'job', 'two', 2, 'failed', 120)),
          true, 'schedule a retry inside the budget');
select is((select status from public.documents where id = :'doc'), 'pending', 'retry leaves document pending');
select is_empty($$select * from public.claim_ingestion_attempt('three')$$, 'respect backoff');
update public.ingestion_jobs set next_attempt_at = now() where id = :'job';
select is((select attempts from public.claim_ingestion_attempt('three')), 3, 'due retry');
select is((select retry_scheduled from public.retry_ingestion_attempt(:'job', 'three', 3, 'failed', 240)),
          false, 'no retry on last failure');
select is((select status from public.documents where id = :'doc'), 'error', 'document failed');
select is((select status from public.ingestion_jobs where id = :'job'), 'failed', 'job failed');

select * from finish();
rollback;
