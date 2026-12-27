# Setup

## Five-minute local path

Prerequisites: Node.js 20+, Docker, and the Supabase CLI.

```bash
npm ci
copy .env.example .env.local
supabase start
supabase db reset
npm run doctor
npm run dev
```

On macOS or Linux, use `cp .env.example .env.local`. Copy the local API URL, anon key, and service-role key printed by `supabase status` into `.env.local`, add an OpenAI API key, and replace `CRON_SECRET` with a long random value. Open `http://localhost:3000`, create a local account, and upload a PDF.

## Full setup

### Environment mapping

The minimum app needs `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `OPENAI_API_KEY`, `NEXT_PUBLIC_APP_URL`, and `CRON_SECRET`. `.env.example` documents optional Google chat, Cohere/LLM reranking, hybrid retrieval, admin, E2E, and MCP settings. OpenAI remains required for embeddings when Google supplies chat generation.

Keep service-role and provider keys server-only. Never expose them through `NEXT_PUBLIC_*`, browser code, screenshots, issues, logs, or evaluation results.

### Supabase and authentication

`supabase start` launches the local stack. `supabase db reset` applies every committed migration, including RLS and the private `documents` bucket. Use local email/password authentication through the app. Inspect service URLs and development keys with `supabase status`.

Uploaded documents enter a durable queue. In development, process one job with:

```bash
curl -H "Authorization: Bearer $CRON_SECRET" http://localhost:3000/api/internal/ingest
```

PowerShell equivalent:

```powershell
Invoke-RestMethod -Headers @{ Authorization = "Bearer $env:CRON_SECRET" } http://localhost:3000/api/internal/ingest
```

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

The TypeScript harness uses the private Supabase corpus referenced by `evals/dataset.jsonl`:

```bash
npm run eval
```

Do not report results while the committed dataset is empty. Result files can contain questions, answers, and retrieved private text; keep them out of version control.

For the Python/Ragas harness, install Python and `uv`:

```bash
cd evals-py
uv sync --frozen
uv run pytest
uv run python -m evals_py.runner
```

