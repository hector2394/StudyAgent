import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { processNextIngestionJob } from '@/lib/ai/ingestion-jobs';
import { GET, POST } from './route';

vi.mock('@/lib/ai/ingestion-jobs', () => ({
  processNextIngestionJob: vi.fn(),
}));

const worker = vi.mocked(processNextIngestionJob);
const url = 'http://localhost/api/internal/ingest';
const token = 'local-test-value';

describe('ingestion worker HTTP boundary', () => {
  beforeEach(() => {
    worker.mockReset();
    vi.stubEnv('CRON_SECRET', token);
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it.each([
    { method: 'GET', headers: new Headers() },
    { method: 'GET', headers: new Headers({ Authorization: token }) },
    { method: 'POST', headers: new Headers({ Authorization: 'Bearer different' }) },
  ])('rejects unauthorized $method before claiming a job', async ({ method, headers }) => {
    const handle = method === 'GET' ? GET : POST;
    const response = await handle(new Request(url, { method, headers }));
    expect(response.status).toBe(401);
    expect(worker).not.toHaveBeenCalled();
  });

  it('fails closed when the server secret is unset', async () => {
    vi.stubEnv('CRON_SECRET', undefined);
    const response = await GET(new Request(url, { headers: { Authorization: 'Bearer undefined' } }));
    expect(response.status).toBe(401);
    expect(worker).not.toHaveBeenCalled();
  });

  it('reports an idle queue on a scheduled GET', async () => {
    worker.mockResolvedValueOnce({ processed: false });
    const response = await GET(new Request(url, { headers: { Authorization: 'Bearer ' + token } }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ processed: false });
    expect(worker).toHaveBeenCalledOnce();
  });

  it.each(['completed', 'retrying', 'failed'] as const)('reports a %s job on manual POST', async status => {
    const result = { processed: true as const, documentId: '20000000-0000-4000-8000-000000000001', status };
    worker.mockResolvedValueOnce(result);
    const response = await POST(new Request(url, {
      method: 'POST', headers: { Authorization: 'Bearer ' + token },
    }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(result);
    expect(worker).toHaveBeenCalledOnce();
  });

  it('keeps internal failures out of the scheduler response', async () => {
    worker.mockRejectedValueOnce(new Error('internal queue detail'));
    const response = await GET(new Request(url, { headers: { Authorization: 'Bearer ' + token } }));
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'Error al procesar la cola de ingesta' });
    expect(worker).toHaveBeenCalledOnce();
  });
});
