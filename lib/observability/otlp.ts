import { randomBytes } from 'node:crypto';
import { after } from 'next/server';
import { z } from 'zod';

const endpointSchema = z.string().url().transform(value => new URL(value)).refine(url => {
  const local = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname);
  return (url.protocol === 'https:' || (local && url.protocol === 'http:'))
    && url.pathname === '/v1/traces' && !url.search && !url.hash && !url.username && !url.password;
});

const requestIdSchema = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
const spanLimit = 32;
const timeoutMs = 1_500;
type Root = 'chat' | 'ingestion';
type Child = 'generation' | 'retrieval' | 'document';
type Status = 'ok' | 'error';

export interface RequestSpan {
  child(name: Child): RequestSpan | undefined;
  end(status: Status, at?: number): void;
}

interface Timing {
  name: Root | Child;
  id: string;
  parent?: string;
  start: number;
  end?: number;
  status?: Status;
}

// Construct a closed OTLP/HTTP JSON payload. Never serialize a request, trace_events row or SDK event.
function encode(traceId: string, timings: Timing[]) {
  const now = Date.now();
  const spans = timings.map(t => ({
    traceId,
    spanId: t.id,
    parentSpanId: t.parent,
    name: `studyagent.${t.name}`,
    kind: t.name === 'chat' ? 2 : 1, // SERVER or INTERNAL
    startTimeUnixNano: `${t.start}000000`,
    endTimeUnixNano: `${Math.max(t.start, t.end ?? now)}000000`,
    // An unfinished stream or a thrown worker error must not look successful.
    status: { code: t.status === 'ok' ? 1 : 2 },
  }));
  return JSON.stringify({
    resourceSpans: [{
      resource: { attributes: [{ key: 'service.name', value: { stringValue: 'studyagent' } }] },
      scopeSpans: [{ scope: { name: 'studyagent' }, spans }],
    }],
  });
}

async function send(endpoint: URL, traceId: string, timings: Timing[]) {
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: encode(traceId, timings),
      signal: AbortSignal.timeout(timeoutMs),
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
    });
    await response.body?.cancel();
    if (!response.ok) console.error('[observability/otlp] collector refused trace');
  } catch {
    // Network exceptions can contain the endpoint or response text.
    console.error('[observability/otlp] export failed');
  }
}

/** Called only with a fresh, server-generated request ID, never a user or document ID. */
export function startRequestTrace(name: Root, requestId: string, start: number): RequestSpan | undefined {
  if (process.env.STUDYAGENT_TRACING !== 'otlp' || process.env.OTEL_SDK_DISABLED?.toLowerCase() === 'true') {
    return;
  }
  const endpoint = endpointSchema.safeParse(process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT);
  if (!endpoint.success || !requestIdSchema.safeParse(requestId).success) {
    console.error('[observability/otlp] invalid trace configuration');
    return;
  }
  const timings: Timing[] = [];
  function open(stage: Root | Child, at: number, parent?: string): RequestSpan {
    const timing: Timing = { name: stage, id: randomBytes(8).toString('hex'), parent, start: at };
    timings.push(timing);
    return {
      child(child) {
        if (timing.end !== undefined || timings.length >= spanLimit) return;
        try {
          return open(child, Date.now(), timing.id);
        } catch {
          console.error('[observability/otlp] child span unavailable');
        }
      },
      end(status, ended = Date.now()) {
        if (timing.end !== undefined) return;
        timing.end = ended;
        timing.status = status;
      },
    };
  }
  try {
    const traceId = requestId.replaceAll('-', '');
    const root = open(name, start);
    after(() => send(endpoint.data, traceId, timings));
    return root;
  } catch {
    console.error('[observability/otlp] export unavailable');
    return;
  }
}
