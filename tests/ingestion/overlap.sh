#!/usr/bin/env bash
# Two real PostgreSQL sessions. The container has no access to a project or host ports.
set -euo pipefail
cd "$(dirname "$0")/../.."
image=pgvector/pgvector:0.8.1-pg17@sha256:3e8b3adfd27b5707128f60956f62a793c3c9326ea8cfaf0eab7adccb5d700b21

{
  cat <<'SETUP'
set -eu
initdb -D /tmp/pg -A peer --auth-host=reject --locale=C.UTF-8 >/dev/null
pg_ctl -D /tmp/pg -l /tmp/server.log -o "-k /tmp -c listen_addresses=''" -w start >/dev/null
pg() { psql -h /tmp -XqAt -v ON_ERROR_STOP=1 "$@"; }
pg <<'SQL'
create role authenticated;
create role anon;
create role service_role bypassrls;
create schema auth;
create table auth.users (id uuid primary key, email text);
create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
SETUP
  cat supabase/migrations/001_initial_schema.sql \
      supabase/migrations/005_reliability_controls.sql \
      supabase/migrations/007_ingestion_attempts.sql
  cat <<'TRIAL'

grant all on all tables in schema public to service_role;
insert into auth.users values ('13000000-0000-4000-8000-000000000001', 'local@example.invalid');
insert into public.documents (id, user_id, title, storage_path, size_bytes)
select ('23000000-0000-4000-8000-00000000000' || n)::uuid, id, 'Sample', 'local-' || n, 1
from auth.users cross join generate_series(1, 2) n;
insert into public.ingestion_jobs (id, user_id, document_id)
select ('33000000-0000-4000-8000-00000000000' || right(id::text, 1))::uuid, user_id, id
from public.documents;
SQL

# The pipes keep the first transaction open until the second one commits.
mkfifo /tmp/locked /tmp/resume
pg > /tmp/first <<'FIRST' &
begin;
set local role service_role;
select id from public.claim_ingestion_attempt('A');
\! echo locked > /tmp/locked
\! cat /tmp/resume > /dev/null
commit;
FIRST
first=$!
read -r state < /tmp/locked
test "$state" = locked

pg > /tmp/second <<'SECOND'
begin;
set local role service_role;
set local statement_timeout = '2s';
select id from public.claim_ingestion_attempt('B');
select count(*) from public.claim_ingestion_attempt('C');
commit;
SECOND

echo resume > /tmp/resume
wait "$first"
test "$(cat /tmp/first)" = '33000000-0000-4000-8000-000000000001'
test "$(sed -n 1p /tmp/second)" = '33000000-0000-4000-8000-000000000002'
test "$(sed -n 2p /tmp/second)" = 0
test "$(pg -c "select count(distinct locked_by) from ingestion_jobs
               where status = 'processing' and attempts = 1")" = 2
echo 'Each worker owns one job. No claim waited on the first transaction.'

# Hold the document as a delete would. A finishing worker must not block
# the cascade to the job while it waits on the document.
pg > /tmp/owner <<'OWNER' &
begin;
set local deadlock_timeout = '100ms';
select id from public.documents where title = 'Sample' and right(id::text, 1) = '1' for update;
\! echo locked > /tmp/locked
\! cat /tmp/resume > /dev/null
delete from public.documents where right(id::text, 1) = '1';
commit;
OWNER
owner=$!
read -r state < /tmp/locked
test "$state" = locked

pg > /tmp/late <<'LATE' &
begin;
set local application_name = 'finish-during-delete';
set local statement_timeout = '10s';
set local deadlock_timeout = '5s';
set local role service_role;
do $$
begin
  perform public.retry_ingestion_attempt('33000000-0000-4000-8000-000000000001', 'A', 1, 'failed', 60);
  raise exception 'Unexpected write to a deleted document';
exception when others then
  if sqlerrm <> 'Inactive ingestion attempt' then raise; end if;
end $$;
commit;
LATE
late=$!
pg <<'WAIT'
do $$
declare
  until_at timestamptz := clock_timestamp() + interval '5 seconds';
begin
  loop
    perform pg_stat_clear_snapshot();
    exit when exists (select 1 from pg_stat_activity
      where application_name = 'finish-during-delete' and wait_event_type = 'Lock');
    if clock_timestamp() > until_at then raise exception 'Worker never waited on owner'; end if;
    perform pg_sleep(0.01);
  end loop;
end $$;
WAIT
echo resume > /tmp/resume
wait "$owner"
wait "$late"
test "$(pg -c 'select count(*) from public.ingestion_jobs')" = 1
echo 'The owner deleted the document and its job before the worker could finish.'
TRIAL
} | docker run --rm -i --network=none --user=postgres --memory=1g --cpus=2 \
  "$image" timeout 60 bash -s
