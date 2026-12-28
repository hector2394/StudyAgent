-- Only the auth identity is simulated. The tables, RLS and RPCs are from the migrations.
\set owner '00000000-0000-4000-8000-000000000001'
\set other '00000000-0000-4000-8000-000000000002'
\set corpus '00000000-0000-4000-8000-000000000003'
\set excluded '00000000-0000-4000-8000-000000000004'
\set foreign_doc '00000000-0000-4000-8000-000000000005'

insert into auth.users values (:'owner', 'a@example.invalid'), (:'other', 'b@example.invalid');
insert into documents (id, user_id, title, storage_path, size_bytes, status) values
  (:'corpus', :'owner', 'HotpotQA', 'paragraphs', 0, 'ready'),
  (:'excluded', :'owner', 'Not selected', 'excluded', 0, 'ready'),
  (:'foreign_doc', :'other', 'Other user', 'other', 0, 'ready');

-- Random UUIDs can change the join order of rows with tied fusion scores.
insert into chunks (id, document_id, user_id, content, chunk_index, embedding)
select ('10000000-0000-4000-8000-' || lpad(ordinal::text, 12, '0'))::uuid,
       :'corpus', :'owner', convert_from(decode(body, 'hex'), 'UTF8'), ordinal, embedding
from inputs where ordinal < :size order by ordinal;

create temp table questions as
select ordinal - :size as n, convert_from(decode(body, 'hex'), 'UTF8') as question, embedding
from inputs where ordinal >= :size;

-- These two out-of-scope chunks are exact matches for the first query.
insert into chunks (document_id, user_id, content, chunk_index, embedding)
select :'excluded', :'owner', question, -1, embedding from questions where n = 0;
insert into chunks (document_id, user_id, content, chunk_index, embedding)
select :'foreign_doc', :'other', question, -2, embedding from questions where n = 0;

grant select on questions, chunks to authenticated;
set role authenticated;
set client_min_messages = warning;
-- Exact search avoids sampling a different HNSW graph on each rebuild.
set enable_indexscan = off;
set enable_bitmapscan = off;

do $$
begin
  if (select count(*) from chunks where chunk_index < 0) <> 1
     or exists (select from chunks where chunk_index = -2) then
    raise exception 'Unexpected cross-user visibility';
  end if;
end $$;

select json_build_object(
  'ordinal', n,
  'vector', array(select chunk_index from match_chunks(embedding, 0.5, 8, auth.uid(), array[:'corpus'::uuid])),
  'unfiltered', array(select chunk_index from match_chunks(embedding, -2, 24, auth.uid(), array[:'corpus'::uuid])),
  'hybrid', array(
    select chunk_index
    from match_chunks_hybrid(question, embedding, 8, 4, 60, auth.uid(), array[:'corpus'::uuid])
    order by rrf_score desc, chunk_index
  )
) from questions order by n;
