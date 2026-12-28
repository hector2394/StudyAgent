# Setup

## Five-minute local path

Use Node.js 20.19 or later on the 20.x line, 22.13 or later on the 22.x
line, or Node.js 24 and above. The locked development tools require
these versions. You also need Docker and Supabase CLI 2.108.0 or later.
The [local mail configuration](https://supabase.com/changelog/supabase-cli-v3)
uses `[local_smtp]`, which CLI 3 also supports.

Start in a fresh local project. The reset command clears the local
Supabase database. Preserve any data you need before running it.

```bash
npm ci
cp .env.example .env.local
supabase start
supabase db reset
```

In PowerShell, use `Copy-Item .env.example .env.local` for the copy step.
Fill in the API URL and keys from `supabase status`, set `OPENAI_API_KEY` and
replace `CRON_SECRET` with a long random value. Leave `MCP_USER_ID` alone
unless you plan to run the MCP server.

```bash
npm run doctor
npm run dev
```

The doctor checks for local tools and missing or placeholder values. It cannot
verify that a key works. Open `http://localhost:3000`, create a local account,
and upload a PDF.

## Full setup

Before rollout, [verify the database and ingestion worker](deployment.md).
The local database checks run without model credentials.

### Environment mapping

The minimum app needs `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `OPENAI_API_KEY`, `NEXT_PUBLIC_APP_URL`, and `CRON_SECRET`. `.env.example` documents optional Google chat, Cohere/LLM reranking, hybrid retrieval, admin, E2E, and MCP settings. OpenAI remains required for embeddings when Google supplies chat generation.

Keep service-role and provider keys server-only. Never expose them through `NEXT_PUBLIC_*`, browser code, screenshots, issues, logs, or evaluation results.

### Supabase and authentication

`supabase start` launches the local stack. `supabase db reset` applies every committed migration, including RLS and the private `documents` bucket. Use local email/password authentication through the app. Inspect service URLs and development keys with `supabase status`.

### Process a local upload

The app reads `.env.local` but your shell does not. Run this from the project
root in a second terminal (Bash or PowerShell). Node reads the worker secret
directly so it stays out of the command history.

```bash
node --env-file=.env.local --input-type=module -e "
  const secret = process.env.CRON_SECRET ?? ''
  if (/^[\x21-\x7e]+$/.test(secret) === false)
    throw Error('Set CRON_SECRET to a printable token without spaces')
  const response = await fetch('http://127.0.0.1:3000/api/internal/ingest', {
    method: 'POST', redirect: 'error', headers: { Authorization: 'Bearer ' + secret }
  })
  if (response.ok === false) throw Error('Worker returned HTTP ' + response.status)
  const job = await response.json()
  console.log(job.processed ? job.status : 'No eligible jobs')
"
```

One call takes the next eligible job, which can be an earlier upload. Check
your PDF on the Documents page. If it is still pending, run the command again
when the next job is eligible. A `retrying` or `failed` result means the
request reached the worker but ingestion did not complete.

### Verification

```bash
npm run lint
npm run typecheck
npm run test
npm run build
```

Install Chromium with `npx playwright install chromium` before the first run.
Run `npm run test:e2e` with local Supabase, an empty ingestion queue and a
dedicated test account. The specs run one at a time because they share the
queue and the worker processes one upload per call.
Set `E2E_USER_EMAIL` and `E2E_USER_PASSWORD` in the test process. The full
upload and chat flow also needs `CRON_SECRET` and OpenAI access.

To check private PDF links without a model call, provide
`NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` from the same
local instance in the test process. Run `npm run test:e2e -- citations.spec.ts`.
The test uploads a two-page PDF, saves a fixture search result, activates the
page link with Enter and checks the response against the uploaded bytes.
It cleans up its conversation and document. Check the Playwright summary
for skips if any required settings are missing.

### MCP

Set `MCP_USER_ID` to the UUID of the local user whose ready documents may be exposed, then run `npm run doctor -- --mcp` and `npm run mcp`. The server uses service-role access and must remain a trusted local stdio process. See [MCP setup](mcp.md).

### Evaluations

For a public retrieval check, run `npm run test -- evals/__tests__/public.test.ts`
after `npm ci`. The [benchmark guide](../evals/public/README.md) also explains
how to reproduce the rankings in a disposable database without provider keys.

For private evaluation, keep the [JSONL cases](../evals/README.md#formato-del-dataset)
outside the checkout. The default `evals/dataset.jsonl` is tracked by Git.
Create a `studyagent-private` directory alongside the repository and save
your `cases.jsonl` there. Use document IDs and labels from your own
instance. These commands use configured providers and can incur charges.

```bash
npm run eval -- ../studyagent-private/cases.jsonl
```

For the Python/Ragas harness, install Python and `uv`. The path changes
because this command runs from `evals-py/`.

```bash
cd evals-py
uv sync --frozen
uv run --frozen pytest
uv run --frozen python -m evals_py.runner --dataset ../../studyagent-private/cases.jsonl
```

Keep inputs and reports private. Reports can include questions, answers
and text from uploaded documents.

