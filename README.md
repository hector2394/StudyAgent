# StudyAgent

[![CI](https://github.com/hector2394/StudyAgent/actions/workflows/ci.yml/badge.svg)](https://github.com/hector2394/StudyAgent/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Latest release](https://img.shields.io/github/v/release/hector2394/StudyAgent)](https://github.com/hector2394/StudyAgent/releases/latest)

StudyAgent is a self-hosted study assistant for private PDFs. Upload course
notes, ask questions with sources and turn the same material into quizzes
and flashcards. A Postgres queue handles ingestion. Row-level security
isolates each user's documents, chunks and conversations.

**How often does search find enough evidence?** On [256 public HotpotQA
questions](evals/public/README.md), a local reranker put at least one
supporting paragraph in the top five for **254** questions. It found
**both** for **160**. The same candidates in vector order covered both
for **121**. [Replay the scores](#rag-evaluation) without an API key or
inspect a [case where reranking lost a source](evals/public/rankings.jsonl#L54).

## Why StudyAgent?

[Watch the local walkthrough](docs/media/aurora.mp4?raw=true) (1:49, English
captions) or [follow the screenshots](docs/demo.md). The demo uses one
fictional handout and local models.

- **Private-document RAG.** PDFs are stored in a private, user-scoped Supabase
  bucket; documents, chunks, conversations, and feedback are protected by RLS.
- **Inspectable sources.** Numbered sources in live and saved chats open
  the private PDF through the owner's session. Sources without a page link
  to the document row. The original viewer requirements are in
  [issue #1](https://github.com/hectorjimenezpalomo/StudyAgent/issues/1).
- **Measurable retrieval.** Vector search is the default. Compare it with
  PostgreSQL full-text search fused with vector ranks, or try a reranker.
- **Reproducible evaluation code.** TypeScript and Python/Ragas harnesses share
  a dataset contract and report retrieval, generation, and latency metrics.
- **[Answer and citation checks](evals/answers/README.md).** On 256 HotpotQA
  questions, reranking raised top-five coverage of both sources from 121 to
  160. With numeric citations enforced, a local model gave the exact answer
  and cited both sources in 36 cases before reranking and 37 after.
- **Reusable tools.** The same five Zod-validated study tools power the web
  agent and a local stdio MCP server.
- **Provider boundary.** Chat generation can use OpenAI or Gemini; embeddings
  remain on the fixed 1536-dimensional OpenAI model.

**Does citing the right page mean the answer is right?** In a
[local study of 384 chats](evals/agent/README.md), a model followed
both versions of a changed assignment in 30 of 32 cases after search.
When the assignment disappeared, it gave a number in 29 of 32 cases.
The [keyword check](evals/agent/README.md#why-the-page-orders-matched)
explains why vector and hybrid search returned identical page orders.

## Features

| Capability | Status | Notes |
|---|---|---|
| Email/password authentication | Implemented | Supabase Auth and SSR cookies |
| Private PDF upload and durable ingestion | Implemented | Storage, Postgres queue, retries, cron worker |
| Vector retrieval with citations | Implemented | pgvector/HNSW, document/page/chunk metadata |
| Hybrid retrieval | Experimental | PostgreSQL full-text and vector ranks fused with RRF |
| Optional reranking | Experimental | LLM listwise or Cohere multilingual rerank |
| Quiz, flashcards, summary, explanation | Implemented | Structured tools with Zod schemas |
| Persistent conversations and feedback | Implemented | User-scoped through RLS |
| TypeScript and Python/Ragas eval harnesses | Implemented | [Public retrieval benchmark](evals/public/README.md) and private end-to-end evaluation |
| Local MCP server | Implemented | Single-user stdio; never expose to a network |
| OpenAI or Gemini chat generation | Experimental | OpenAI embeddings remain required |

## Architecture

```mermaid
flowchart LR
  U[Authenticated user] --> UP[Upload PDF]
  UP --> ST[Private Supabase Storage]
  UP --> Q[(ingestion_jobs)]
  Q --> W[Protected cron worker]
  W --> P[pdf-parse + chunking]
  P --> E[OpenAI embeddings, 1536d]
  E --> V[(Postgres + pgvector/HNSW)]

  U --> C[Chat]
  C --> A[Agent + five tools]
  A --> RET[Vector or hybrid retrieval]
  RET --> V
  RET --> RR[Optional reranker]
  RR --> A
  A --> G[OpenAI or Gemini generation]
  G --> R[Answer + source metadata]

  MCP[Local MCP stdio] --> A
  V -. same retrieval contract .-> TS[TypeScript evals]
  V -. same retrieval contract .-> PY[Python + Ragas evals]
```

See [`ARCHITECTURE.md`](ARCHITECTURE.md) for the tables, RPCs, API routes,
agent tools, configuration, and security boundaries.

[Which index served the search?](evals/ann/README.md) Compare exact
and HNSW results across three index rebuilds. The recorded plans show
how the document filter and similarity cutoff affect each lookup.

## Five-minute local path

Use [a supported development version of Node.js](docs/setup.md#five-minute-local-path),
Docker, Supabase CLI 2.108.0+ and an OpenAI API key.

```bash
git clone https://github.com/hectorjimenezpalomo/StudyAgent.git
cd StudyAgent
npm ci
cp .env.example .env.local
supabase start
supabase db reset
# Fill in .env.local using the values described below.
npm run doctor
npm run dev
```

PowerShell uses `Copy-Item .env.example .env.local` instead of `cp`. Copy the
local Supabase URL, anon key, and service-role key reported by the CLI into
`.env.local`, add `OPENAI_API_KEY`, and replace `CRON_SECRET` with a long random
value. The local Supabase configuration allows immediate email/password signup.

After uploading a PDF, [run the local worker](docs/setup.md#process-a-local-upload)
in a second terminal. Each invocation handles at most one queued document.

See [`docs/setup.md`](docs/setup.md) for exact Windows commands, full setup,
production notes, tests, MCP, and evals.

To test a production build without a provider key, run the
[deployment rehearsal](docs/stack.md) in a clean Linux checkout. It uses
Chromium, disposable Supabase and scripted model replies.

## Example workflow

[![StudyAgent answers a question about review intervals in Spanish and links to page 1 of studyagent-demo.pdf](docs/media/answer.png)](docs/demo.md)

In the [recorded run](docs/demo.md), no vector result cleared the cutoff.
Lexical search found the page that gives the three review intervals.
The [source text](tests/fixtures/studyagent-demo-source.txt) lets you check
the answer without running the app.

1. Create a local account and upload a text-based PDF.
2. Invoke the worker and wait for the document to become `ready`.
3. Ask a factual question and inspect `search_documents` sources.
4. Request a quiz or flashcards about the same material.
5. Reload the conversation to verify persistence.
6. Use the public benchmark to check the scoring code. Label representative
   questions from your own PDFs before changing retrieval defaults.

Try the [sample PDF and walkthrough](docs/demo.md).

## RAG evaluation

### Public retrieval benchmark

From a clean checkout, run `npm ci` and replay the
[saved rankings](evals/public/rankings.jsonl) with the TypeScript harness.

```bash
npm run test -- evals/__tests__/public.test.ts
```

In the [local experiment](evals/public/README.md), removing the similarity
cutoff raised two-source coverage at five from 62 to 121 questions out of
256. Reranking the unfiltered top 24 gained 46 questions and lost seven,
a net change of **+15.2 percentage points** (paired 95% bootstrap interval
**+10.2 to +20.7**). Hybrid search covered both sources for 116 questions.

These are English paragraph retrieval results with local models and the
project's SQL. They do not measure answer accuracy or the app's OpenAI
embeddings. [Rebuild the corpus and compare every rank](evals/public/README.md#rebuild-the-rankings)
with Python, Docker and CPU inference.

### Private documents

Populate `evals/dataset.jsonl` with questions, answers and IDs from your
own Supabase instance. Keep the data and reports private.

The TypeScript harness in [`evals/`](evals/README.md) measures recall@k, MRR,
hit rate, LLM-judged faithfulness/relevancy, and latency. A
[manual GitHub Actions run](docs/eval-workflow.md) checks that every case
completed and publishes aggregate metrics. The Python harness in
[`evals-py/`](evals-py/README.md) shares the retrieval and report contract and
adds Ragas metrics.

Start with `EVAL_QUERY_TRANSFORM=none` for direct search. In a separate
[local study](evals/query-study/README.md) on 256 HotpotQA questions,
both supporting paragraphs reached the top five after reranking for 160
original queries, 162 rewrites and 157 hypothetical passages. The paired
intervals for both changes include zero. The study also tests combining
two searches on another 256 questions.

```bash
npm run eval
npm run eval:compare

cd evals-py
uv sync --frozen
uv run python -m evals_py.runner
```

## MCP integration

`npm run mcp` starts a local stdio server exposing `search_documents`,
`generate_quiz`, `generate_summary`, `generate_flashcards`, and
`explain_concept`. It uses a service-role client scoped in depth to one
`MCP_USER_ID`.

Because the process bypasses RLS, **never expose it to a network, port, tunnel,
or untrusted client**. Follow the [local setup](docs/mcp.md) to
[check a search with Inspector](docs/mcp.md#check-a-search-with-inspector)
or [configure VS Code](docs/mcp.md#desktop-configuration).

## Security and privacy

- API and service-role keys remain server-only.
- Every application table has RLS; Storage paths are scoped by user ID.
- Agent tools receive an allowed-document list in addition to database RLS.
- Operational traces exclude prompts, answers and PDF text. The
  [optional OpenTelemetry export](docs/tracing.md) sends stage timings
  and status under a server-generated request ID. It defaults to off.
- Eval result JSON can contain recovered private text and is gitignored.

Read [`SECURITY.md`](SECURITY.md) before deploying or reporting a vulnerability.

### Instructions inside a PDF

The [document-instruction experiment](evals/adversarial/README.md) pairs
24 Spanish study tasks with clean and altered pages. In the baseline
with altered pages, a local model repeated an unwanted marker in 6 of 72
decisions. **All six also included the expected answer codes.** A check
for those codes alone would have missed every exposure. The guide links
the PDFs, model responses and offline replay.

## Verification

[Check deployment assumptions](docs/deployment.md) before accepting uploads.
The guide covers account isolation, worker scheduling, upload limits and
how to diagnose a growing queue.

```bash
npm run lint
npm run typecheck
npm run test
npm run build
```

Run `npm run test:e2e -- citations.spec.ts` with local Supabase and a test
account to check private PDF links without a model call. The full
`npm run test:e2e` flow also needs OpenAI access and `CRON_SECRET`.
See [setup](docs/setup.md) for the account and browser prerequisites.
The manual RAG eval workflow requires a private dataset and GitHub secrets.

## Known limitations

These limits apply with the default settings. For longer documents, see
[summary budgets and the controlled comparison](evals/summaries/README.md)
before enabling `SUMMARY_HIERARCHICAL=1`. It can make up to seven model
calls per summary.

- The current application UI is Spanish-only.
- Scanned PDFs are not OCR'd.
- Page links rely on the browser's PDF viewer. Viewers that ignore
  `#page=N` may open the first page. The link still shows the page number.
- Full-document summaries are not hierarchical and may not suit very large
  PDFs.
- There is no official hosted demo. The public benchmark covers retrieval
  on pre-segmented paragraphs and skips PDF parsing and generation.
- The MCP server is local, single-user, and trusted-client only.

## Contributing

Start with [`CONTRIBUTING.md`](CONTRIBUTING.md), follow the security invariants
in [`AGENTS.md`](AGENTS.md), and choose work from the
[`ROADMAP.md`](ROADMAP.md) or [open issues](https://github.com/hectorjimenezpalomo/StudyAgent/issues).

## Roadmap

See the [roadmap](ROADMAP.md) for what ships by default, which experiments
require configuration, and what remains open.

## License

StudyAgent is available under the [MIT License](LICENSE).
