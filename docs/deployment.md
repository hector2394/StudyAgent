# Verify a StudyAgent deployment

An upload can succeed while its document stays pending. The
[upload route](../app/api/upload/route.ts) stores the PDF and queues a job.
A separate [worker](../lib/ai/ingestion-jobs.ts) extracts the text and writes
the embeddings. Check both stages before accepting documents.

## Test the database locally

Use a fresh disposable local project with Docker and the Supabase CLI.
Use the [local configuration compatible with CLI 3](https://github.com/hector2394/StudyAgent/pull/70)
if your checkout still has an `[inbucket]` section. From the repository root
run the following checks without a provider key.

```bash
npm ci
npm run test -- app/api/internal/ingest/route.test.ts
supabase start
supabase test db supabase/tests/database/private_retrieval.test.sql
```

The [HTTP tests](../app/api/internal/ingest/route.test.ts) replace job processing
to isolate authorization and response handling. The
[database test](../supabase/tests/database/private_retrieval.test.sql)
runs against the application migrations. It creates two accounts and three
documents in a transaction. Every passage has the same vector and shares a keyword.
With no filters, both searches must find two pages for one account and
one for the other. The test also checks narrower filters, job visibility
and the private bucket setting.

The [CLI test runner](https://supabase.com/docs/reference/cli/supabase-test-db)
uses pgTAP. The fixture rolls back. Keep it local, with no remote target.
The test sets the database role and subject directly. It skips browser
authentication, Storage object downloads, generation and relevance scoring.

## Check the host before rollout

- Use separate staging and production Supabase projects. Apply reviewed
  migrations in order. Never run a local reset against a shared database.
  Check the [environment mapping](setup.md#environment-mapping) at build
  and runtime. The public URL and anon key must identify the same project
  as the server credentials. Keep the service role and provider keys out
  of public variables. Review database permissions independently of HTTP
  authorization.
- The [upload limit](../lib/ai/config.ts) defaults to 25 MiB. The
  [bucket](../supabase/migrations/003_documents_storage.sql) has the same
  cap. On Vercel the [default function request limit](https://vercel.com/docs/functions/limitations#request-body-size)
  is 4.5 MB for the whole multipart body. For example, set
  `MAX_UPLOAD_BYTES=4000000` to leave space for form fields and test both
  sides of that limit. Check PDF downloads too. A proxy can reject a
  request before the route validates it.
- [The schedule](../vercel.json) invokes `GET /api/internal/ingest` every
  five minutes. [Vercel Hobby](https://vercel.com/docs/schedules/cron-jobs/usage-and-pricing)
  rejects that frequency. Choose a compatible scheduler. On another host
  arrange the equivalent authenticated request yourself.
  [Vercel Cron](https://vercel.com/docs/schedules/cron-jobs/manage-cron-jobs)
  runs against production and sends `CRON_SECRET` as a bearer token. A
  secret rotation takes effect with a new deployment. Check the first
  scheduled run after deployment or rollback.
- Each invocation claims at most one job. Twelve scheduled ticks per hour
  mean at most twelve attempts per hour from that schedule alone, assuming
  one request per tick. Retries consume attempts too. Measure queue delay
  and processing time on representative PDFs before sizing the worker.
  The [route](../app/api/internal/ingest/route.ts) requests a 60-second
  execution limit.

## Exercise an isolated staging build

1. Use a fresh queue and two test accounts in separate browser sessions.
   Verify the exact candidate revision. Run `npm run build` and
   `npm run start` for a local production build. With normal providers,
   ingestion and chat can incur charges.
2. On the application origin, an unauthenticated worker request should
   return 401. With an empty queue, the authorized invocation should
   return `processed: false`. Use the [local worker command](setup.md).
   If the command references a shell variable, load `CRON_SECRET` into that
   shell securely. Next.js reads `.env.local` for the app. A separate shell
   does not inherit it. Keep tokens out of URLs, history and screenshots.
3. Upload the [fictional handout](../tests/fixtures/studyagent-demo.pdf)
   as the first user. **After upload, invoke the authorized worker again**
   if no scheduler is running. `npm run start` does not run cron jobs.
   With a scheduler, wait for the next tick. Confirm the job becomes
   `completed` and the document becomes `ready`. Ask when to review a
   difficult flashcard.
   Compare the cited page with the [original](../tests/fixtures/studyagent-demo-source.txt).
   Reload the thread. Check that the other account cannot see the document,
   read the file or open the conversation.
4. Record the revision, environment, provider and retrieval mode, observed
   delay and outcome. Keep IDs, credentials and document contents out of
   shared logs. Check for skipped tests when using `npm run test:e2e`.
   An empty test queue and a manual invocation do not verify a hosted
   schedule.

## Diagnose pending uploads

HTTP 200 can also carry `retrying` or `failed`. Check the job outcome.
Run this aggregate in a trusted operator session with visibility across
the queue. A normal user session only sees that user's rows.

```sql
select
  count(*) filter (where status in ('queued', 'retrying')
                         and next_attempt_at <= now()) as due,
  max(now() - next_attempt_at) filter (
    where status in ('queued', 'retrying') and next_attempt_at <= now()
  ) as oldest_delay,
  count(*) filter (where status = 'processing'
                         and locked_at < now() - interval '15 minutes') as stale,
  count(*) filter (where status = 'failed') as failed
from public.ingestion_jobs;
```

- A growing delay across ticks warrants checking scheduler delivery,
  authentication, available worker capacity and provider errors.
- [The claim function](../supabase/migrations/005_reliability_controls.sql)
  can reclaim a processing job after its lock is over 15 minutes old.
  The `stale` column counts those jobs separately from `due`.
- `failed` counts retained terminal failures. Check the cause before
  retrying. If a release breaks ingestion or user isolation, pause intake,
  preserve the queue and revert to a compatible application revision.
  Recheck secrets and the scheduler. An application rollback does not
  undo database migrations.
