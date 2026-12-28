import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { after } from 'next/server';
import { z } from 'zod';
import { startRequestTrace } from '../otlp';

vi.mock('next/server', () => ({ after: vi.fn() }));
vi.mock('node:crypto', { spy: true });

const requestId = '2426c49c-2a7f-4f98-86ba-22de3bfe9af3';
const endpoint = 'http://127.0.0.1:4318/v1/traces';
const post = vi.fn<typeof fetch>();
const spanId = z.string().regex(/^[0-9a-f]{16}$/);
const span = z.object({
  name: z.enum(['studyagent.chat', 'studyagent.generation', 'studyagent.retrieval',
    'studyagent.ingestion', 'studyagent.document']),
  traceId: z.literal(requestId.replaceAll('-', '')),
  spanId,
  parentSpanId: spanId.optional(),
  kind: z.union([z.literal(1), z.literal(2)]),
  startTimeUnixNano: z.string().regex(/^\d{19}$/),
  endTimeUnixNano: z.string().regex(/^\d{19}$/),
  status: z.object({ code: z.union([z.literal(1), z.literal(2)]) }).strict(),
}).strict();

async function flush() {
  const work = vi.mocked(after).mock.calls[0][0];
  if (typeof work !== 'function') throw new Error('Expected deferred export');
  await work();
}

function sentSpans() {
  expect(post).toHaveBeenCalledTimes(1);
  const [url, options] = post.mock.calls[0];
  expect(String(url)).toBe(endpoint);
  expect(options).toMatchObject({
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    credentials: 'omit', cache: 'no-store', redirect: 'error', signal: expect.any(AbortSignal),
  });
  const body: unknown = JSON.parse(String(options?.body));
  const spans = z.object({
    resourceSpans: z.tuple([z.object({
      scopeSpans: z.tuple([z.object({ spans: z.array(span) })]),
    })]),
  }).parse(body).resourceSpans[0].scopeSpans[0].spans;
  expect(body).toStrictEqual({
    resourceSpans: [{
      resource: { attributes: [{ key: 'service.name', value: { stringValue: 'studyagent' } }] },
      scopeSpans: [{ scope: { name: 'studyagent' }, spans }],
    }],
  });
  return spans;
}

beforeEach(() => {
  vi.stubEnv('STUDYAGENT_TRACING', 'otlp');
  vi.stubEnv('OTEL_EXPORTER_OTLP_TRACES_ENDPOINT', endpoint);
  vi.stubEnv('OTEL_SDK_DISABLED', undefined);
  vi.stubGlobal('fetch', post);
  post.mockResolvedValue(new Response('{}'));
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.mocked(console.error).mockRestore();
  vi.mocked(after).mockReset();
  post.mockReset();
});

describe('private OTLP export', () => {
  it('lets the request continue when a child cannot get a span ID', async () => {
    const root = startRequestTrace('chat', requestId, Date.now());
    vi.mocked(randomBytes).mockImplementationOnce(() => { throw new Error('test-only detail'); });
    expect(root?.child('generation')).toBeUndefined();
    root?.end('ok');
    await flush();
    expect(sentSpans().map(item => item.name)).toEqual(['studyagent.chat']);
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain('test-only detail');
  });

  it('does nothing by default or with the kill switch', () => {
    vi.stubEnv('STUDYAGENT_TRACING', undefined);
    expect(startRequestTrace('chat', requestId, Date.now())).toBeUndefined();
    vi.stubEnv('STUDYAGENT_TRACING', 'otlp');
    vi.stubEnv('OTEL_SDK_DISABLED', 'true');
    expect(startRequestTrace('chat', requestId, Date.now())).toBeUndefined();
    expect(after).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  });

  it.each([
    undefined, 'broken', 'http://example.org/v1/traces', 'https://secret@example.org/v1/traces',
    'https://example.org/v1/traces?token=secret', 'file:///v1/traces', 'http://localhost:4318/other',
  ])('does not send to an invalid target', target => {
    vi.stubEnv('OTEL_EXPORTER_OTLP_TRACES_ENDPOINT', target);
    expect(startRequestTrace('chat', requestId, Date.now())).toBeUndefined();
    expect(after).not.toHaveBeenCalled();
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain('secret');
  });

  it('does not use arbitrary text as a trace ID', () => {
    expect(startRequestTrace('chat', 'private-input', Date.now())).toBeUndefined();
    expect(after).not.toHaveBeenCalled();
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain('private-input');
  });

  it('links concurrent searches to the agent span using the server request ID', async () => {
    const chat = startRequestTrace('chat', requestId, Date.now());
    const generation = chat?.child('generation');
    const first = generation?.child('retrieval');
    const second = generation?.child('retrieval');
    second?.end('error');
    first?.end('ok');
    generation?.end('ok');
    chat?.end('ok');
    expect(post).not.toHaveBeenCalled();
    await flush();
    const [root, agent, a, b] = sentSpans();
    expect(root).toMatchObject({ name: 'studyagent.chat', kind: 2 });
    expect(root.parentSpanId).toBeUndefined();
    expect(agent).toMatchObject({ name: 'studyagent.generation', parentSpanId: root.spanId });
    expect(a).toMatchObject({ name: 'studyagent.retrieval', parentSpanId: agent.spanId, status: { code: 1 } });
    expect(b).toMatchObject({ name: 'studyagent.retrieval', parentSpanId: agent.spanId, status: { code: 2 } });
    expect(new Set([root.spanId, agent.spanId, a.spanId, b.spanId]).size).toBe(4);
    expect(root.endTimeUnixNano >= root.startTimeUnixNano).toBe(true);
  });

  it('bounds the batch and marks interrupted operations as errors', async () => {
    const chat = startRequestTrace('chat', requestId, Date.now());
    const generation = chat?.child('generation');
    for (let i = 0; i < 50; i++) generation?.child('retrieval');
    generation?.end('error');
    generation?.end('ok');
    await flush();
    const spans = sentSpans();
    expect(spans).toHaveLength(32);
    expect(spans.every(s => s.status.code === 2)).toBe(true);
  });

  it('handles scheduler errors before any network call', () => {
    vi.mocked(after).mockImplementationOnce(() => { throw new Error('private-detail'); });
    expect(startRequestTrace('ingestion', requestId, Date.now())).toBeUndefined();
    expect(post).not.toHaveBeenCalled();
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain('private-detail');
  });

  it.each(['refused', 'timeout'])('isolates collector failure: %s', async reason => {
    if (reason === 'refused') post.mockResolvedValueOnce(new Response('private-detail', { status: 503 }));
    else post.mockRejectedValueOnce(new DOMException('private-detail', 'TimeoutError'));
    startRequestTrace('ingestion', requestId, Date.now())?.end('ok');
    await expect(flush()).resolves.toBeUndefined();
    expect(post).toHaveBeenCalledTimes(1);
    expect(console.error).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain('private-detail');
  });
});
