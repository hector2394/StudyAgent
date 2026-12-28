-- The host supplies 384-dimensional MiniLM rows. Keep production storage at 1536.
create temp table prepared as
select doc, ordinal, convert_from(decode(body, 'hex'), 'UTF8') as content,
  (embedding::real[] || array_fill(0::real, array[1152]))::vector(1536) as embedding
from inputs;

create temp table questions as
select ordinal, embedding from prepared where doc = -1 order by ordinal;
grant select on questions, chunks to authenticated;

\set other '00000000-0000-4000-8000-000000000002'
insert into auth.users values (auth.uid(), 'one@example.invalid'), (:'other', 'two@example.invalid');
create temp table targets as
select n as doc, ('00000000-0000-4000-8000-00000000010' || n)::uuid as id,
       case when n < 4 then auth.uid() else :'other'::uuid end as owner
from generate_series(0, 7) n;

insert into documents (id, user_id, title, storage_path, size_bytes, status)
select id, owner, 'Book ' || doc, 'book-' || doc, 0, 'ready' from targets;

-- In this disposable database only. Keep the profiler off during warm-up.
load 'auto_explain';
set client_min_messages = notice;
set auto_explain.log_nested_statements = on;
set auto_explain.log_analyze = on;
set auto_explain.log_timing = off;
set auto_explain.log_buffers = on;
set auto_explain.log_format = json;
set auto_explain.log_level = notice;
