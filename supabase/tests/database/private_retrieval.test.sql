begin;
-- The hybrid RPC compares against an empty tsquery, which emits a NOTICE.
set local client_min_messages = warning;
select plan(14);

-- Identical vectors and a shared keyword make every page eligible for both searches.
insert into auth.users (id, email)
values
  ('10000000-0000-4000-8000-000000000001', 'first@example.invalid'),
  ('10000000-0000-4000-8000-000000000002', 'second@example.invalid');

insert into public.documents (id, user_id, title, storage_path, size_bytes, status)
select doc_id, owner_id, title, owner_id || '/' || doc_id || '.pdf', 100, 'ready'
from (values
  ('20000000-0000-4000-8000-000000000001'::uuid, '10000000-0000-4000-8000-000000000001'::uuid, 'North'),
  ('20000000-0000-4000-8000-000000000002'::uuid, '10000000-0000-4000-8000-000000000001'::uuid, 'South'),
  ('20000000-0000-4000-8000-000000000003'::uuid, '10000000-0000-4000-8000-000000000002'::uuid, 'East')
) as fixtures(doc_id, owner_id, title);

insert into public.chunks (document_id, user_id, content, chunk_index, page_number, embedding)
select id, user_id, 'Aurora ' || title, 0, 1, array_fill(1::real, array[1536])::vector
from public.documents
where user_id in ('10000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002');

insert into public.ingestion_jobs (document_id, user_id, status)
select document_id, user_id, 'completed' from public.chunks
where user_id in ('10000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002');

select is((select public from storage.buckets where id = 'documents'), false, 'PDF bucket exists and is private');

set local role authenticated;
set local request.jwt.claim.sub = '10000000-0000-4000-8000-000000000001';

select results_eq(
  $$select title from public.documents order by title$$,
  array['North', 'South'], 'first account sees both of its documents only'
);
select results_eq(
  $$select content from public.chunks order by content$$,
  array['Aurora North', 'Aurora South'], 'chunk reads respect the same boundary'
);
select results_eq(
  $$select document_id from public.ingestion_jobs order by document_id$$,
  array['20000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000002']::uuid[],
  'job reads respect the same boundary'
);

-- The RPCs must enforce RLS even when the caller omits both optional filters.
select results_eq(
  $$select content from public.match_chunks(array_fill(1::real, array[1536])::vector) order by content$$,
  array['Aurora North', 'Aurora South'], 'unfiltered vector search'
);
select results_eq(
  $$select content from public.match_chunks_hybrid('Aurora', array_fill(1::real, array[1536])::vector)
    order by content$$,
  array['Aurora North', 'Aurora South'], 'unfiltered hybrid search'
);

select results_eq(
  $$select content from public.match_chunks(
      array_fill(1::real, array[1536])::vector,
      p_document_ids => array['20000000-0000-4000-8000-000000000002',
                              '20000000-0000-4000-8000-000000000003']::uuid[])$$,
  array['Aurora South'], 'vector search intersects the requested and visible documents'
);
select results_eq(
  $$select content from public.match_chunks_hybrid(
      'Aurora', array_fill(1::real, array[1536])::vector,
      p_document_ids => array['20000000-0000-4000-8000-000000000001']::uuid[])$$,
  array['Aurora North'], 'hybrid search can narrow the visible documents to one'
);
select is_empty(
  $$select id from public.match_chunks(array_fill(1::real, array[1536])::vector,
      p_document_ids => array[]::uuid[])$$,
  'an empty vector filter is distinct from an omitted filter'
);
select is_empty(
  $$select id from public.match_chunks_hybrid('Aurora', array_fill(1::real, array[1536])::vector,
      p_document_ids => array[]::uuid[])$$,
  'an empty hybrid filter is distinct from an omitted filter'
);
select is_empty(
  $$select id from public.match_chunks(array_fill(1::real, array[1536])::vector,
      p_user_id => '10000000-0000-4000-8000-000000000002')$$,
  'a user filter cannot widen vector access'
);
select is_empty(
  $$select id from public.match_chunks_hybrid('Aurora', array_fill(1::real, array[1536])::vector,
      p_user_id => '10000000-0000-4000-8000-000000000002')$$,
  'a user filter cannot widen hybrid access'
);

set local request.jwt.claim.sub = '10000000-0000-4000-8000-000000000002';

select results_eq(
  $$select content from public.match_chunks(array_fill(1::real, array[1536])::vector)$$,
  array['Aurora East'], 'the second account can retrieve its own page by vector'
);
select results_eq(
  $$select content from public.match_chunks_hybrid('Aurora', array_fill(1::real, array[1536])::vector)$$,
  array['Aurora East'], 'the second account can retrieve its own page by hybrid search'
);

reset role;
select * from finish();
rollback;
