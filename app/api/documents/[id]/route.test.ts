import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '@/lib/supabase/server';
import { GET } from './route';

vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));

const owner = '11111111-1111-4111-8111-111111111111';
const id = '22222222-2222-4222-8222-222222222222';
const path = `${owner}/${id}.pdf`;
const pdf = new Blob(['%PDF-1.7\nprivate pages'], { type: 'application/pdf' });

function request(documentId = id) {
  return GET(new Request(`http://localhost/api/documents/${documentId}`), {
    params: Promise.resolve({ id: documentId }),
  });
}

function mockClient(options: {
  anonymous?: boolean;
  document?: { storage_path: string } | null;
  lookupError?: boolean;
  storageError?: boolean;
} = {}) {
  const error = { message: 'private-storage-detail' };
  const query = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    maybeSingle: async () => ({
      data: options.document === undefined ? { storage_path: path } : options.document,
      error: options.lookupError ? error : null,
    }),
  };
  const download = vi.fn(async () => options.storageError
    ? { data: null, error }
    : { data: pdf, error: null });
  const from = vi.fn(() => query);
  const bucket = vi.fn(() => ({ download }));
  vi.mocked(createClient).mockResolvedValue({
    auth: { getUser: async () => ({ data: { user: options.anonymous ? null : { id: owner } } }) },
    from,
    storage: { from: bucket },
  } as unknown as Awaited<ReturnType<typeof createClient>>);
  return { from, bucket, query, download };
}

describe('GET /api/documents/[id]', () => {
  beforeEach(() => vi.clearAllMocks());

  it('rejects malformed IDs before looking up a user', async () => {
    expect((await request('not-an-id')).status).toBe(400);
    expect(createClient).not.toHaveBeenCalled();
  });

  it('rejects signed-out requests before looking up a document', async () => {
    const { from, bucket } = mockClient({ anonymous: true });
    expect((await request()).status).toBe(401);
    expect(from).not.toHaveBeenCalled();
    expect(bucket).not.toHaveBeenCalled();
  });

  it('serves the selected PDF privately and inline', async () => {
    const { from, bucket, query, download } = mockClient();
    const response = await request();
    expect(response.status).toBe(200);
    expect(from).toHaveBeenCalledWith('documents');
    expect(query.eq).toHaveBeenCalledWith('id', id);
    expect(query.eq).toHaveBeenCalledWith('user_id', owner);
    expect(bucket).toHaveBeenCalledWith('documents');
    expect(download).toHaveBeenCalledWith(path);
    expect(response.headers.get('Content-Type')).toBe('application/pdf');
    expect(response.headers.get('Content-Disposition')).toMatch(/^inline/);
    expect(response.headers.get('Cache-Control')).toContain('no-store');
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(await response.arrayBuffer()).toEqual(await pdf.arrayBuffer());
  });

  it('does not distinguish an invisible row from a mismatched storage path', async () => {
    const first = mockClient({ document: null });
    const missing = await request();
    expect(missing.status).toBe(404);
    const body = await missing.text();
    expect(first.bucket).not.toHaveBeenCalled();
    for (const storage_path of [`other/${id}.pdf`, `${owner}/another.pdf`]) {
      const { bucket } = mockClient({ document: { storage_path } });
      const response = await request();
      expect(response.status).toBe(404);
      expect(await response.text()).toBe(body);
      expect(bucket).not.toHaveBeenCalled();
    }
  });

  it.each(['lookupError', 'storageError'] as const)('keeps %s private', async (failure) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const { download } = mockClient({ [failure]: true });
      const response = await request();
      expect(response.status).toBe(500);
      expect(await response.text()).not.toContain('private-storage-detail');
      expect(JSON.stringify(log.mock.calls)).not.toContain('private-storage-detail');
      if (failure === 'lookupError') expect(download).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });
});
