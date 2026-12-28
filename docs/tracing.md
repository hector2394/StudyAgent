# Follow one request through StudyAgent

A slow answer and a slow search can look identical in the chat window. The
optional [OTLP/HTTP JSON writer](../lib/observability/otlp.ts) lets a
collector show when the agent ran and which searches it waited for.
It exports a small set of spans after the response. It is off by default.

## What leaves the server

| Span | Start and end |
| --- | --- |
| `studyagent.chat` | Request start through the final metadata write. Eligible after the ready-document lookup succeeds. |
| ↳ `studyagent.generation` | Start of the streamed agent loop through its last step. Includes tool time. |
| ↳ ↳ `studyagent.retrieval` | One allowed search, including page lookup or lexical fallback when used. Parallel calls can overlap. |
| `studyagent.ingestion` | One processing attempt through completion or retry handling. Each attempt has a fresh trace. |
| ↳ `studyagent.document` | PDF download, parsing, embedding and publication of the chunks. |

A document span covers both preparation and publication. If the worker
receives a publication error, both spans report an error even if the PDF
parsed successfully. A lost acknowledgement can follow a commit. Check
[the job state](ingestion.md#rollout-and-recovery) before retrying.

A chat with no ready documents has no generation span. An idle worker
emits nothing. Avoid adding child durations to their parents. They overlap.
A failed page or lexical read marks the search as an error even if another
document returned a match. An empty successful search is still a success.
Interrupted spans are errors. When the SDK calls `onFinish`, a step with an
error or an unknown finish reason marks the chat event as failed. If the
stream aborts before that callback, the error spans can lack a corresponding
database row. These statuses describe execution and say nothing about
answer quality.

Each trace uses the server-generated `trace_events.request_id` without
hyphens. The exporter ignores incoming trace headers. The only other fields
are random span IDs and parent links, fixed service, scope and stage names,
span kinds, start and end times and status codes. The formatter builds
these fields explicitly. It never forwards the database row. Prompts,
answers, PDF contents, user, document, conversation and job IDs, provider
errors, model settings and secrets stay out of the payload.

Anyone with access to both systems can join the request ID to local
metadata. Restrict collector access and retention accordingly. An operator
with database access can check recent correlations without selecting
account or document information.

```sql
select replace(request_id::text, '-', '') as trace_id, stage, status
from public.trace_events
order by created_at desc
limit 10;
```

## Inspect a local trace

From the repository root, run an [OpenTelemetry Collector](https://opentelemetry.io/docs/collector/install/docker/)
on local port 4318. This [configuration](otel-collector.yaml) only prints
the received spans. The image is the core collector, version 0.167.0.

```bash
docker run --rm -p 127.0.0.1:4318:4318 \
  --mount "type=bind,source=$PWD/docs/otel-collector.yaml,target=/etc/otelcol/config.yaml,readonly" \
  otel/opentelemetry-collector@sha256:5aa3a4501ec3748a48ec7bc1558ce8803d8250f3f859cd8fbc789f3f771dac83
```

In a second terminal follow [local setup](setup.md), set the following
server variables in `.env.local` and restart the app.

```dotenv
STUDYAGENT_TRACING=otlp
OTEL_EXPORTER_OTLP_TRACES_ENDPOINT=http://127.0.0.1:4318/v1/traces
```

Upload the [demo PDF](demo.md). On a local server, run the authorized
worker **after** upload, wait for the document to become ready and ask a
question that requires a source. The app's normal embedding and generation
charges apply. A search span appears only when the agent retrieves data.
Compare the collector's Trace ID to the query above. Stop the collector and
set `STUDYAGENT_TRACING=off` before restarting to disable export.

For a check without credentials or a collector, install the locked packages
with `npm ci` and run the local tests.

```bash
npm run test -- lib/observability/__tests__/otlp.test.ts app/api/chat/route.test.ts lib/ai/__tests__/tools.test.ts lib/ai/__tests__/ingestion-jobs.test.ts
```

## Delivery and failure handling

This is a narrow [OTLP](https://opentelemetry.io/docs/specs/otlp/) exporter
for these application stages. It does not activate framework instrumentation,
forward third-party context or install a global SDK. Use a trusted HTTPS
collector with the exact path `/v1/traces`. Plain HTTP is limited to loopback.
Use an internal collector to handle upstream authentication. Credentials in
the URL, query strings, fragments and redirects are unsupported.
`OTEL_SDK_DISABLED=true` also disables this writer.

[Next.js after](https://nextjs.org/docs/app/api-reference/functions/after)
schedules one POST per eligible request, capped at 32 spans, with a
1.5-second timeout. There is no retry or persistent buffer. The oldest
spans take priority when the cap is reached. A platform timeout can stop
delivery. Failures produce a fixed diagnostic without server or exception
details. Monitor collector rejection counters for partial acceptance, as
the writer discards response bodies. The existing database events are
recorded independently.
