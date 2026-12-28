begin;
select plan(9);

-- Check effective access, including inherited and default privileges.
select is(
  has_function_privilege(role_name::name, signature, 'EXECUTE'),
  allowed,
  format('%s may execute %s = %s', role_name, signature, allowed)
)
from (values
  ('anon', false),
  ('authenticated', false),
  ('service_role', true)
) as callers(role_name, allowed)
cross join (values
  ('public.claim_ingestion_job(text)'),
  ('public.complete_ingestion_job(uuid)'),
  ('public.retry_ingestion_job(uuid,text,integer)')
) as worker(signature);

select * from finish();
rollback;
