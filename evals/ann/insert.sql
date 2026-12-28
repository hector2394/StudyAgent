insert into chunks (document_id, user_id, content, chunk_index, embedding)
select t.id, t.owner, p.content, p.ordinal, p.embedding
from prepared p join targets t using (doc)
where p.doc between :lo and :hi
order by p.doc, p.ordinal;
analyze chunks;
