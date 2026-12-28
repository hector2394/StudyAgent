-- The ingestion worker uses the service client. Account for direct role
-- grants as well as the PostgreSQL PUBLIC default.
revoke execute on function
  public.claim_ingestion_job(text),
  public.complete_ingestion_job(uuid),
  public.retry_ingestion_job(uuid, text, integer)
from public, anon, authenticated;

grant execute on function
  public.claim_ingestion_job(text),
  public.complete_ingestion_job(uuid),
  public.retry_ingestion_job(uuid, text, integer)
to service_role;
