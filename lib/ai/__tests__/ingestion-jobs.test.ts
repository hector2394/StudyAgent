import { beforeEach, describe, expect, it, vi } from 'vitest';
import { after } from 'next/server';
import { ingestDocument } from '../ingest';
import { processNextIngestionJob } from '../ingestion-jobs';
import { createAdminClient } from '@/lib/supabase/admin';

vi.mock('next/server', () => ({ after: vi.fn() }));

vi.mock('../ingest', () => ({
  ingestDocument: vi.fn(),
}));

vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: vi.fn(),
}));

const JOB = {
  id: '11111111-1111-4111-8111-111111111111',
  document_id: '22222222-2222-4222-8222-222222222222',
  user_id: '33333333-3333-4333-8333-333333333333',
  attempts: 1,
  max_attempts: 3,
  terminal: false,
};

const prepared = {
  ok: true as const,
  pageCount: 2,
  chunks: [{ content: 'one', page_number: 1, embedding: '[0,1]' }],
};

function mockAdminClient(options: {
  jobs?: unknown[];
  retry?: boolean;
  onPublish?: () => void;
  publishError?: boolean;
  retryError?: boolean;
} = {}) {
  const rpc = vi.fn(async (name: string) => {
    if (name === 'claim_ingestion_attempt') return { data: options.jobs ?? [JOB], error: null };
    if (name === 'publish_ingestion_attempt') options.onPublish?.();
    if (name === 'publish_ingestion_attempt' && options.publishError) {
      return { data: null, error: { message: 'No acknowledgement' } };
    }
    if (name === 'retry_ingestion_attempt') {
      if (options.retryError) return { data: null, error: { message: 'Stale' } };
      return { data: [{ retry_scheduled: options.retry ?? true, attempts: 1 }], error: null };
    }
    return { data: null, error: null };
  });
  const insert = vi.fn<(event: { request_id: string }) => Promise<{ error: null }>>()
    .mockResolvedValue({ error: null });
  const eq = vi.fn(async () => ({ error: null }));
  const update = vi.fn(() => ({ eq }));
  const from = vi.fn((table: string) => {
    if (table === 'trace_events') return { insert };
    return { update };
  });

  vi.mocked(createAdminClient).mockReturnValue({ rpc, from } as never);
  return { rpc, from, update, eq, insert };
}

describe('processNextIngestionJob', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('reclama y completa una ingesta correcta', async () => {
    const { rpc, insert } = mockAdminClient();
    vi.mocked(ingestDocument).mockResolvedValue(prepared);

    await expect(processNextIngestionJob('worker-test')).resolves.toEqual({
      processed: true,
      documentId: JOB.document_id,
      status: 'completed',
    });

    expect(rpc).toHaveBeenCalledWith('claim_ingestion_attempt', { p_worker_id: 'worker-test' });
    expect(rpc).toHaveBeenCalledWith('publish_ingestion_attempt', {
      p_job_id: JOB.id, p_attempt: 1, p_worker_id: 'worker-test',
      p_chunks: prepared.chunks, p_page_count: prepared.pageCount,
    });
    expect(insert).toHaveBeenCalledWith(
      expect.objectContaining({ stage: 'ingestion', status: 'ok', user_id: JOB.user_id })
    );
  });

  it('keeps failure details and identifiers in the worker when the collector is down', async () => {
    const { insert } = mockAdminClient();
    const post = vi.fn<typeof fetch>().mockRejectedValue(new Error('private-detail'));
    vi.stubGlobal('fetch', post);
    vi.stubEnv('STUDYAGENT_TRACING', 'otlp');
    vi.stubEnv('OTEL_SDK_DISABLED', undefined);
    vi.stubEnv('OTEL_EXPORTER_OTLP_TRACES_ENDPOINT', 'https://example.org/v1/traces');
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      vi.mocked(ingestDocument).mockResolvedValue({ ok: false, error: 'private-pdf-text' });
      await expect(processNextIngestionJob('private-worker')).resolves.toMatchObject({ status: 'retrying' });
      const work = vi.mocked(after).mock.calls[0][0];
      if (typeof work !== 'function') throw new Error('Expected deferred export');
      await work();
      const body = String(post.mock.calls[0][1]?.body);
      expect(body).toContain(insert.mock.calls[0][0].request_id.replaceAll('-', ''));
      expect(body).toContain('studyagent.ingestion');
      expect(body).toContain('studyagent.document');
      expect(body).not.toContain('"code":1');
      for (const value of [JOB.id, JOB.user_id, JOB.document_id, 'private-']) {
        expect(body).not.toContain(value);
      }
      expect(JSON.stringify(log.mock.calls)).not.toContain('private-detail');
    } finally {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
      log.mockRestore();
    }
  });

  it.each([
    { publishError: false, code: 1 },
    { publishError: true, code: 2 },
  ])('exports the publication outcome for both spans (publishError=$publishError)', async ({ publishError, code }) => {
    mockAdminClient({ publishError });
    vi.mocked(ingestDocument).mockResolvedValue(prepared);
    const post = vi.fn<typeof fetch>().mockResolvedValue(new Response(null));
    vi.stubGlobal('fetch', post);
    vi.stubEnv('STUDYAGENT_TRACING', 'otlp');
    vi.stubEnv('OTEL_SDK_DISABLED', undefined);
    vi.stubEnv('OTEL_EXPORTER_OTLP_TRACES_ENDPOINT', 'https://example.org/v1/traces');
    try {
      const job = processNextIngestionJob('worker-test');
      if (publishError) await expect(job).rejects.toThrow('No se pudo completar la ingesta');
      else await expect(job).resolves.toMatchObject({ status: 'completed' });

      const work = vi.mocked(after).mock.calls[0][0];
      if (typeof work !== 'function') throw new Error('Expected deferred export');
      await work();
      const payload: unknown = JSON.parse(String(post.mock.calls[0][1]?.body));
      expect(payload).toMatchObject({
        resourceSpans: [{ scopeSpans: [{ spans: [
          { name: 'studyagent.ingestion', status: { code } },
          { name: 'studyagent.document', status: { code } },
        ] }] }],
      });
    } finally {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
  });

  it('reintenta una ingesta fallida y devuelve el documento a pending', async () => {
    const { rpc, update } = mockAdminClient();
    vi.mocked(ingestDocument).mockResolvedValue({ ok: false, error: 'Fallo temporal' });

    await expect(processNextIngestionJob('worker-test')).resolves.toEqual({
      processed: true,
      documentId: JOB.document_id,
      status: 'retrying',
    });

    expect(rpc).toHaveBeenCalledWith('retry_ingestion_attempt', {
      p_job_id: JOB.id, p_attempt: 1, p_worker_id: 'worker-test',
      p_error: 'Fallo temporal', p_retry_delay_seconds: 60,
    });
    expect(update).not.toHaveBeenCalled();
  });

  it('includes the database publication in the recorded latency', async () => {
    vi.useFakeTimers();
    try {
      const { insert } = mockAdminClient({ onPublish: () => vi.advanceTimersByTime(4_000) });
      vi.mocked(ingestDocument).mockImplementation(async () => {
        vi.advanceTimersByTime(100);
        return prepared;
      });
      await processNextIngestionJob('timed');
      expect(insert).toHaveBeenCalledWith(
        expect.objectContaining({ stage: 'ingestion', status: 'ok', latency_ms: 4_100 })
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not prepare a document on an empty queue or after the final timeout', async () => {
    mockAdminClient({ jobs: [] });
    await expect(processNextIngestionJob('idle')).resolves.toEqual({ processed: false });
    mockAdminClient({ jobs: [{ ...JOB, terminal: true, attempts: 3 }] });
    await expect(processNextIngestionJob('timeout')).resolves.toEqual({
      processed: true, documentId: JOB.document_id, status: 'failed',
    });
    expect(ingestDocument).not.toHaveBeenCalled();
  });

  it('rejects ambiguous or invalid claims before embedding', async () => {
    for (const jobs of [[JOB, JOB], [{ ...JOB, terminal: undefined }], [{ ...JOB, attempts: 4 }]]) {
      mockAdminClient({ jobs });
      await expect(processNextIngestionJob('invalid')).rejects.toThrow();
    }
    expect(ingestDocument).not.toHaveBeenCalled();
  });

  it('does not issue a compensating write after an unacknowledged publication', async () => {
    const { rpc, update, insert } = mockAdminClient({ publishError: true });
    vi.mocked(ingestDocument).mockResolvedValue(prepared);
    await expect(processNextIngestionJob('late')).rejects.toThrow();
    expect(rpc.mock.calls.map(([name]) => name)).toEqual([
      'claim_ingestion_attempt', 'publish_ingestion_attempt',
    ]);
    expect(update).not.toHaveBeenCalled();
    expect(insert).not.toHaveBeenCalled();
  });

  it('does not update the document when the retry no longer owns the job', async () => {
    const { update, insert } = mockAdminClient({ retryError: true });
    vi.mocked(ingestDocument).mockResolvedValue({ ok: false, error: 'failed' });
    await expect(processNextIngestionJob('late')).rejects.toThrow();
    expect(update).not.toHaveBeenCalled();
    expect(insert).not.toHaveBeenCalled();
  });

  it('returns a terminal preparation failure when the retry budget runs out', async () => {
    mockAdminClient({ jobs: [{ ...JOB, max_attempts: 1 }], retry: false });
    vi.mocked(ingestDocument).mockResolvedValue({ ok: false, error: 'failed' });
    await expect(processNextIngestionJob('last')).resolves.toMatchObject({ status: 'failed' });
  });
});
