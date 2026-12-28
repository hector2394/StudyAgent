select json_build_array(q.ordinal, array(
  select coalesce((array_position(:'selected'::uuid[], document_id) - 1) * :size
                  + chunk_index, -1)
  from match_chunks(q.embedding, 0.5, 8, auth.uid(), :'selected'::uuid[])
))
from (select ordinal, embedding from questions order by ordinal) q
