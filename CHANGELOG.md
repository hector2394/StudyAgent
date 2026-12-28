# Changelog

All notable changes to StudyAgent are documented in this file. The format is
based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the
project follows semantic versioning for public releases.

## [Unreleased]

### Added

- Open-source governance, contribution, security, and community-health files.
- Reproducible setup checks, demo documentation, and maintenance automation.
- [Owner-only page links](docs/demo.md) in new and saved conversations.
- [Public retrieval rankings](evals/public/README.md) and offline checks
  for [answers and citations](evals/answers/README.md),
  [changes to PDF evidence](evals/agent/README.md) and
  [instructions in retrieved pages](evals/adversarial/README.md).
- Experiments on [filtered HNSW scans](evals/ann/README.md),
  [query transformations](evals/query-study/README.md) and
  [hierarchical summaries](evals/summaries/README.md).
- [Deployment checks](docs/stack.md), [MCP verification](docs/mcp.md)
  and [optional OpenTelemetry export](docs/tracing.md).

### Changed

- [Worker rollout](docs/ingestion.md#rollout-and-recovery) requires
  migrations 006 and 007 in order. Pause and drain old workers before
  switching versions. Only the current attempt can replace the chunks
  and mark an upload ready.
- [Manual evaluations](docs/eval-workflow.md) validate every case before
  publishing aggregate metrics. Keep datasets outside the checkout.
- The [Python evaluator](evals-py/README.md) now uses Ragas 0.4.4. Re-run
  the baseline with the same lock before comparing answer relevance.

### Fixed

- Preserve identifiers split by text spacing or line wraps when
  [extracting new PDFs](tests/fixtures/README.md#text-spacing).
- Check supported development tools during [setup](docs/setup.md)
  and start the evaluation and MCP commands on supported Node 20 versions.

### Security

- Limit execution of the [worker functions](supabase/migrations/006_worker_function_grants.sql)
  to the service role among API clients.

## [0.1.0] - 2026-08-12

### Added

- Email/password authentication with private, user-scoped PDF storage.
- Durable PDF ingestion with extraction, chunking, OpenAI embeddings, retries,
  and status polling.
- RAG chat with source metadata, structured quizzes and flashcards, summaries,
  explanations, and persistent conversations.
- Vector retrieval, experimental hybrid BM25 plus RRF retrieval, and optional
  LLM or Cohere reranking.
- OpenAI or Gemini chat generation while retaining 1536-dimensional OpenAI
  embeddings.
- TypeScript and Python/Ragas evaluation harnesses and a manual GitHub Actions
  evaluation workflow.
- Local stdio MCP server exposing the five user-scoped study tools.
- Privacy-preserving operational traces, user feedback, rate limiting, and an
  allowlisted admin view.

### Known limitations

- The product UI is currently Spanish-only.
- Scanned PDFs require OCR before upload.
- Citation links identify the document and page but do not open an embedded PDF
  viewer at that page.
- No public evaluation corpus, published baseline, or hosted demo is available.
- The MCP server is single-user and local-only.

[Unreleased]: https://github.com/hector2394/StudyAgent/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/hector2394/StudyAgent/releases/tag/v0.1.0
