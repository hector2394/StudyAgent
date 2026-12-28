# Recovering an interrupted upload

A worker may pause after reading a PDF and resume after another worker
has reclaimed the job. The replacement chunks, document status and job
status must all describe the same attempt. An acknowledgement can also
be lost after the database has committed.

## What changes at each step

1. [Claim one job](../supabase/migrations/007_ingestion_attempts.sql).
   PostgreSQL skips rows locked by other claimers. It records the
   unique worker ID, increments the attempt number and sets the
   document to `ingesting`. The transaction ends before the worker
   downloads the PDF or requests embeddings.
2. [Prepare all chunks](../lib/ai/ingest.ts) in memory. An embedding
   failure leaves the previous chunks in place. The upload route stores
   the PDF as `<user-id>/<document-id>.pdf`. Preparation checks the same
   path before using the service client.
3. [Publish or retry](../lib/ai/ingestion-jobs.ts). Both operations lock
   the processing job and match the worker **and** attempt number.
   Publication replaces the chunks, sets the document to `ready` and
   completes the job in one transaction. The database derives ownership
   and chunk order. If any row fails, the entire replacement rolls back.
   On a preparation failure, the retry transaction updates the document
   and job together.

A failed preparation schedules a retry after 60 seconds, then 120
seconds, doubling up to 15 minutes. A scheduler may pick it up later.
If the worker disappears while the job is processing, the next worker
can take over after 15 minutes. A timeout counts against the same
budget as a reported failure. When the budget is spent, the next
claim closes the job as `failed` and the document as `error` without
calling the embedding service. The failure appears in the admin count
without adding an unobserved duration to the latency percentiles.
Successful ingestion timing includes the database publication.

An expired timestamp makes the job eligible for takeover. The current
worker can still finish until another worker claims it. If two workers
prepare the same PDF, both may incur charges. Only the current attempt
can publish through the new functions. The entire set of vectors must
fit in one database request. Test the request size and duration with
representative PDFs before enabling uploads.

## Rollout and recovery

Pause scheduled and manual workers and drain outstanding requests.
Apply migrations in order, including [the service-role grant review](https://github.com/hector2394/StudyAgent/pull/78)
before migration 007. The new functions use the caller's privileges
and grant execution only to the service role among API clients.
The old functions remain for compatibility. Older workers update
chunks directly and cannot safely overlap with the new version.

Deploy the worker and check a synthetic upload before resuming the
schedule. If a publication returns an error, check the job and
document before taking action. A lost response can leave the job
completed and the document ready. If the transaction rolled back,
the job stays in `processing` until a later claim can recover it.
The worker avoids a second write when the outcome is uncertain.
To revert the worker, pause and drain it first. Leave the migration
in place and verify queue state before restarting a single version.

## Reproduce the checks

With Docker running, check two simultaneous PostgreSQL sessions in a
disposable container. This script uses the queue migrations, a minimal
auth fixture and no project credentials. Session A claims the first
job and keeps its transaction open. Session B must take the second job
and commit before A can continue. A further claim must find no work. The last check holds a document lock
while a worker tries to report a failure. The owner's delete must cascade
to the job without a deadlock, and the worker must reject the late result.

```bash
bash tests/ingestion/overlap.sh
```

With a fresh local Supabase stack and an empty queue, run
`supabase test db`. The [transaction tests](../supabase/tests/database/ingestion_attempts.test.sql)
move the lock timestamp back, try late writes, fail the second row in
a replacement, and exercise both retry outcomes. All fixtures roll back.
For the preparation and worker unit tests, run the following after
`npm ci`.

```bash
npm run test -- lib/ai/__tests__/ingest.test.ts lib/ai/__tests__/ingestion-jobs.test.ts
```
