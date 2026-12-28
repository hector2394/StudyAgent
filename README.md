# StudyAgent

[![CI](https://github.com/hector2394/StudyAgent/actions/workflows/ci.yml/badge.svg)](https://github.com/hector2394/StudyAgent/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Latest release](https://img.shields.io/github/v/release/hector2394/StudyAgent)](https://github.com/hector2394/StudyAgent/releases/latest)

StudyAgent is a self-hosted RAG app for private PDFs. Students can ask a
question, open the cited page and turn their notes into flashcards or a
quiz. It runs on Next.js, Supabase and pgvector. The interface is in Spanish.

[Watch the 1:49 demo](docs/media/aurora.mp4?raw=true) ·
[Run the app](#run-locally) ·
[Replay the evaluations](#rag-evaluation) ·
[Check the deployment](docs/stack.md)

## Does better retrieval lead to better answers?

A local cross-encoder reranked the same 24 unfiltered vector candidates
for each of 256 English HotpotQA questions. The top five contained both
supporting paragraphs for **39 more questions**. In a follow-up that
required local Qwen3 to return integer citations, the number of exact
answers with both correct citations rose by **one**.

| Outcome | Vector order | Reranked |
|---|---:|---:|
| [Both sources in the top five](evals/public/README.md#results) | 121 | 160 |
| [Exact answer and both citations](evals/answers/README.md#three-ways-to-handle-citation-numbers) | 36 | 37 |

Reranking brought both sources into the top five for 46 questions and
lost a source on seven. Coverage rose by 15.2 percentage points (paired
95% bootstrap interval +10.2 to +20.7). The answer and citation check
gained 18 matches and lost 17, a change of +0.4 points (−3.9 to +5.1).
That interval includes zero, so the evidence for an answer improvement
is inconclusive.

Why constrain citations? In the original run, Qwen3 returned citation
numbers as strings in 267 of 512 replies. The strict parser rejected
those replies. Only 10 answers in vector order and nine after reranking
passed both checks.

Replay both runs offline with Python 3.11+ from the repository root.
Look for `available` and `joint` under `constrained` to check the table.

```bash
python evals/answers/replay.py
```

## From a PDF to a citation

[![A Spanish answer gives review intervals of one, three and seven days and links to page 1 of the Aurora handout](docs/media/answer.png)](docs/demo.md)

In [this recorded session](docs/demo.md), no vector result cleared the
similarity threshold. Lexical search found the page with all three
intervals. Check the [handout](tests/fixtures/studyagent-demo.pdf) or
[plain text](tests/fixtures/studyagent-demo-source.txt), then follow the
[flashcards and saved conversation](docs/demo.md#follow-the-evidence).
The recording uses fictional notes and local models.

### Can a wrong answer cite the right page?

In a [384-chat study](evals/agent/README.md), local Qwen3 chose no tools
in 192 free-choice turns. When the test supplied the first search, the
model tracked changed assignments in 30 of 32 cases per search mode. When
the requested assignment disappeared, it still gave a number in 29 of 32.
[Inspect one reply](evals/agent/decisions.jsonl#L10) or check
[why vector and hybrid search returned identical page orders](evals/agent/README.md#why-the-page-orders-matched).

## Features

| Area | How it works |
|---|---|
| Accounts | Email and password sign-in with Supabase Auth. Row-level security isolates each user's documents, conversations and feedback. |
| Ingestion | A Postgres queue drives [PDF processing](docs/ingestion.md). The worker publishes the chunks and marks the document ready in one transaction. |
| Retrieval | Vector search with pgvector is the default. Hybrid search fuses full-text and vector ranks. LLM and Cohere reranking are optional. |
| Study tools | Search, quizzes, flashcards, summaries and explanations share Zod schemas between the web app and the [local MCP server](docs/mcp.md). |
| Providers | OpenAI or Gemini generates the chat reply. The app uses OpenAI for 1536-dimensional embeddings with either chat provider. |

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

## Run locally

Use [a supported development version of Node.js](docs/setup.md#five-minute-local-path),
Docker, Supabase CLI 2.108.0+ and an OpenAI API key. Start with a new
local project. The reset command clears the local database. Embeddings
and model calls can incur provider charges.

```bash
git clone https://github.com/hector2394/StudyAgent.git
cd StudyAgent
npm ci
cp .env.example .env.local
supabase start
supabase db reset
```

PowerShell uses `Copy-Item .env.example .env.local` instead of `cp`. Copy the
local Supabase URL, anon key, and service-role key reported by the CLI into
`.env.local`, add `OPENAI_API_KEY`, and replace `CRON_SECRET` with a long random
value. The local Supabase configuration allows immediate email/password signup.

```bash
npm run doctor
npm run dev
```

Open `http://localhost:3000` and create an account. Upload the
[sample PDF](tests/fixtures/studyagent-demo.pdf), then [run the local worker](docs/setup.md#process-a-local-upload)
in a second terminal. Each invocation handles at most one queued document. When
the status is `ready`, ask a question, follow the source back to the PDF
and reload the conversation to check that the citation persists.

See [`docs/setup.md`](docs/setup.md) for exact Windows commands, full setup,
production notes, tests, MCP, and evals.

To test a production build without a provider key, run the
[deployment rehearsal](docs/stack.md) in a clean Linux checkout. It uses
Chromium, disposable Supabase and scripted model replies.
[View the runs on GitHub Actions](https://github.com/hector2394/StudyAgent/actions/workflows/stack.yml).

## RAG evaluation

### Replay the public studies

From the repository root, install once with `npm ci`. These checks replay
saved evidence without access to Supabase or model providers.

```bash
npm run test -- evals/__tests__/public.test.ts
node --import tsx evals/agent/replay.ts
```

In the [retrieval study](evals/public/README.md), 254 of 256 questions had
at least one relevant paragraph in the first five after reranking. Only
160 had both. Of the 96 remaining questions, **59 lacked a source in the
candidate pool**. No reordering of those candidates could recover it.
[Inspect a loss](evals/public/rankings.jsonl#L54) or
[rebuild the rankings](evals/public/README.md#rebuild-the-rankings).

Removing the similarity cutoff raised two-source coverage from 62 to
121 questions. Hybrid search covered 116. Comparing hybrid with the
unfiltered baseline separates the effect of removing the cutoff from
the effect of including full-text search.

[Rewrites and hypothetical passages](evals/query-study/README.md) covered
both sources after reranking for 162 and 157 questions respectively,
compared with 160 for the original queries. Both paired intervals include
zero. These experiments leave the default vector search unchanged.

### Evaluate private documents

Store questions and labels **outside the checkout**. Both harnesses read
the [same JSONL format](evals/README.md#formato-del-dataset). For example,
place `cases.jsonl` in a `studyagent-private` directory next to the repository.
The local commands use your configured services and can incur charges.

```bash
npm run eval -- ../studyagent-private/cases.jsonl
cd evals-py
uv sync --frozen
uv run --frozen python -m evals_py.runner --dataset ../../studyagent-private/cases.jsonl
```

The [TypeScript harness](evals/README.md) measures recall, mean reciprocal
rank, hit rate, judged faithfulness and relevance, and latency. The
[Python harness](evals-py/README.md) adds Ragas metrics. Keep the same data,
index and dependency versions when comparing settings.

From the repository root, pass both report paths to `npm run eval:compare --`.
Without paths, it looks for two different configurations, which can skip a
run that used the same settings. The [manual workflow](docs/eval-workflow.md)
checks that every case completed before publishing aggregate metrics.

## MCP integration

`npm run mcp` starts a local stdio server exposing `search_documents`,
`generate_quiz`, `generate_summary`, `generate_flashcards`, and
`explain_concept`. It uses a service-role client scoped to one `MCP_USER_ID`.

Because the process bypasses RLS, **never expose it to a network, port, tunnel,
or untrusted client**. Follow the [local setup](docs/mcp.md) to
[check a search with Inspector](docs/mcp.md#check-a-search-with-inspector)
or [configure VS Code](docs/mcp.md#desktop-configuration).

## Security and privacy

- Provider keys and the Supabase service-role key remain server-only.
- Each application table enforces row-level security. Storage paths are scoped by user ID.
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
- The default summary uses a single bounded request. Larger inputs may
  exceed its budget.
- There is no hosted demo. Use the [local recording](docs/demo.md) or
  [run the deployment rehearsal](docs/stack.md).
- The MCP server is local, single-user, and trusted-client only.

## Contributing

Start with [`CONTRIBUTING.md`](CONTRIBUTING.md), follow the security invariants
in [`AGENTS.md`](AGENTS.md), and choose work from the
[`ROADMAP.md`](ROADMAP.md) or [open issues](https://github.com/hector2394/StudyAgent/issues).

## License

The code uses the [MIT License](LICENSE). The HotpotQA study artifacts have
separate CC BY-SA 4.0 attribution and reuse terms. See the notes for
[retrieval](evals/public/README.md#attribution),
[answers](evals/answers/README.md#attribution),
[query expansion](evals/query-study/README.md#attribution) and
[index search](evals/ann/README.md#attribution).
