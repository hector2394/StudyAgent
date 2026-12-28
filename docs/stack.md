# Rehearse a production build locally

Use this check to answer a deployment question. Can a fresh installation turn
a private PDF into a searchable document and keep the reply after a reload?

The [workflow](../.github/workflows/stack.yml) runs on an Ubuntu runner with
read-only repository access. It skips changes limited to Markdown, docs and
the evaluation directories. No hosted account, provider key or private
dataset is needed.

## Run it

Use a clean Linux checkout with Node 22.13 or later in the 22.x line, npm,
Bash, `ss`, local Docker and [Supabase CLI](https://supabase.com/docs/reference/cli/supabase-start)
3.8.0. Leave loopback ports 54321, 54322 and 31731 free. The first run
downloads the service images and Chromium.

```bash
npm ci
npx playwright install --with-deps chromium
bash tests/stack/verify.sh
```

The runner rejects dotenv files that Next.js could load. It copies the
repository migrations into a new temporary Supabase project on PostgreSQL
17, runs database tests when present, then builds and serves Next.js. The
project uses a minimal local configuration. It does not import the settings
or data of an existing Supabase project.

## What a pass covers

1. A new account signs in through Chromium and uploads the
   [Aurora PDF](../tests/fixtures/studyagent-demo.pdf) to private storage.
2. An unauthenticated worker request returns 401. The authenticated worker
   claims that document, parses it and stores its chunks. The document is
   ready and the next worker call finds an empty queue.
3. The browser asks about Aurora. The test server intercepts the model SDK's
   HTTP requests. It supplies unit vectors and requests `search_documents`.
   It streams a fixed answer only if the tool returns the same chunk as the
   real `match_chunks` RPC, with the expected text and page-one source.
4. The answer survives a reload. A second account gets 404 when requesting
   the document status or trying to continue the first account's chat.

A skipped test fails the run. The runner withholds raw server, CLI and
browser output because it can contain credentials. Normal exits, errors
and handled interrupts stop the disposable services and remove their data.
If the process is killed abruptly, inspect local Docker resources for
the unique `studyagent-stack-` project before removing anything.

This exercises the default vector path with one document. It cannot
measure ranking quality, generation quality, hosted platform limits or the
scheduler. Use [the RAG evaluations](../README.md#rag-evaluation) to compare
retrieval settings and `npm run test:e2e` to exercise a configured provider.
