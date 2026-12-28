-- Experiment only, installed in the disposable benchmark database.
-- Keep RLS and the two scope predicates inside the nearest-neighbor query.
create function public.trial_match_chunks(
  query_embedding vector(1536),
  match_threshold float default 0.5,
  match_count int default 8,
  p_user_id uuid default null,
  p_document_ids uuid[] default null
)
returns table (
  id uuid,
  document_id uuid,
  content text,
  chunk_index int,
  page_number int,
  similarity float
)
language plpgsql
security invoker
stable
as $$
begin
  return query
  with nearest as materialized (
    select c.id, c.document_id, c.content, c.chunk_index, c.page_number,
      c.embedding <=> query_embedding as distance
    from public.chunks c
    where (p_user_id is null or c.user_id = p_user_id)
      and (p_document_ids is null or c.document_id = any(p_document_ids))
    order by c.embedding <=> query_embedding
    limit match_count
  )
  select n.id, n.document_id, n.content, n.chunk_index, n.page_number,
    1 - n.distance as similarity
  from nearest n
  where 1 - n.distance > match_threshold
  order by n.distance;
end;
$$;
