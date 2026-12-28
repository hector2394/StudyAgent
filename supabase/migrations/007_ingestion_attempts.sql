-- Run each transition in a single transaction. Workers do not hold a database
-- connection while downloading, parsing or embedding the PDF.
create function public.claim_ingestion_attempt(p_worker_id text)
returns table (
  id uuid,
  document_id uuid,
  user_id uuid,
  attempts integer,
  max_attempts integer,
  terminal boolean
)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  job public.ingestion_jobs%rowtype;
  failure text;
begin
  if nullif(btrim(p_worker_id), '') is null then
    raise exception 'Missing worker ID';
  end if;

  select j.* into job
  from public.ingestion_jobs j
  join public.documents d on d.id = j.document_id
  where (j.status in ('queued', 'retrying') and j.next_attempt_at <= now())
     or (j.status = 'processing' and j.locked_at < now() - interval '15 minutes')
  order by j.next_attempt_at, j.created_at, j.id
  for no key update of d skip locked
  for update of j skip locked
  limit 1;

  if not found then
    return;
  end if;

  -- A worker that dies before reporting failure has still used an attempt.
  if job.attempts >= job.max_attempts then
    failure := 'Se agotaron los intentos de ingesta.';
  end if;

  update public.documents d
  set status = case when failure is null then 'ingesting' else 'error' end,
      error_message = failure
  where d.id = job.document_id and d.user_id = job.user_id;
  if not found then
    failure := 'Documento no disponible para esta ingesta.';
  end if;

  update public.ingestion_jobs j
  set status = case when failure is null then 'processing' else 'failed' end,
      attempts = j.attempts + case when failure is null then 1 else 0 end,
      locked_at = case when failure is null then now() end,
      locked_by = case when failure is null then p_worker_id end,
      last_error = failure,
      updated_at = now()
  where j.id = job.id
  returning j.* into job;

  if failure is not null then
    -- No preparation ran on this invocation. Count the failure without a latency sample.
    insert into public.trace_events (request_id, user_id, stage, status, error_code, metadata)
    values (gen_random_uuid(), job.user_id, 'ingestion', 'error',
            case when job.attempts >= job.max_attempts then 'ingestion_attempts_exhausted'
                 else 'ingestion_document_unavailable' end,
            jsonb_build_object('attempt', job.attempts, 'retry_scheduled', false));
  end if;

  return query select job.id, job.document_id, job.user_id, job.attempts,
                      job.max_attempts, failure is not null;
end;
$$;

create function public.publish_ingestion_attempt(
  p_job_id uuid,
  p_worker_id text,
  p_attempt integer,
  p_chunks jsonb,
  p_page_count integer default null
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  job public.ingestion_jobs%rowtype;
begin
  -- DELETE locks the parent and cascades to its job. Use that same order.
  perform 1 from public.documents d
  where d.id = (select j.document_id from public.ingestion_jobs j where j.id = p_job_id)
  for no key update;

  select j.* into job
  from public.ingestion_jobs j
  where j.id = p_job_id and j.status = 'processing'
    and j.attempts = p_attempt and j.locked_by = p_worker_id
  for update;
  if not found then
    raise exception 'Inactive ingestion attempt';
  end if;

  if jsonb_typeof(p_chunks) is distinct from 'array' or jsonb_array_length(p_chunks) = 0 then
    raise exception 'Expected at least one chunk';
  end if;

  update public.documents d
  set status = 'ready', error_message = null,
      page_count = p_page_count, ingested_at = now()
  where d.id = job.document_id and d.user_id = job.user_id;
  if not found then
    raise exception 'Document unavailable';
  end if;

  delete from public.chunks c where c.document_id = job.document_id;
  -- Use the column's vector type, regardless of which schema hosts pgvector.
  -- Only use the payload for text, page and vector. Derive scope and order here.
  insert into public.chunks (document_id, user_id, content, chunk_index, page_number, embedding)
  select job.document_id, job.user_id, c.content, c.ordinality - 1, c.page_number, c.embedding
  from jsonb_populate_recordset(null::public.chunks, p_chunks) with ordinality as c;

  perform public.complete_ingestion_job(p_job_id);
end;
$$;

create function public.retry_ingestion_attempt(
  p_job_id uuid,
  p_worker_id text,
  p_attempt integer,
  p_error text,
  p_retry_delay_seconds integer
)
returns table (retry_scheduled boolean, attempts integer)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  job public.ingestion_jobs%rowtype;
  scheduled boolean;
begin
  -- DELETE locks the parent and cascades to its job. Use that same order.
  perform 1 from public.documents d
  where d.id = (select j.document_id from public.ingestion_jobs j where j.id = p_job_id)
  for no key update;

  select j.* into job
  from public.ingestion_jobs j
  where j.id = p_job_id and j.status = 'processing'
    and j.attempts = p_attempt and j.locked_by = p_worker_id
  for update;
  if not found then
    raise exception 'Inactive ingestion attempt';
  end if;

  select r.retry_scheduled into strict scheduled
  from public.retry_ingestion_job(p_job_id, p_error, p_retry_delay_seconds) r;

  update public.documents d
  set status = case when scheduled then 'pending' else 'error' end,
      error_message = case when scheduled
        then 'La ingesta falló temporalmente y se reintentará automáticamente.'
        else left(p_error, 500) end
  where d.id = job.document_id and d.user_id = job.user_id;
  if not found then
    raise exception 'Document unavailable';
  end if;

  return query select scheduled, job.attempts;
end;
$$;

revoke execute on function
  public.claim_ingestion_attempt(text),
  public.publish_ingestion_attempt(uuid, text, integer, jsonb, integer),
  public.retry_ingestion_attempt(uuid, text, integer, text, integer)
from public, anon, authenticated;

grant execute on function
  public.claim_ingestion_attempt(text),
  public.publish_ingestion_attempt(uuid, text, integer, jsonb, integer),
  public.retry_ingestion_attempt(uuid, text, integer, text, integer)
to service_role;
