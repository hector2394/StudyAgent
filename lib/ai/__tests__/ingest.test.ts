import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  __ingestTestUtils,
  runIngestDocument,
  type IngestDependencies,
} from '../ingest';

const DOCUMENT_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';
const path = `${USER_ID}/${DOCUMENT_ID}.pdf`;
const EMBEDDING = Array.from({ length: 1536 }, () => 0.1);

function fixture(overrides: Partial<Omit<IngestDependencies, 'supabase'>> = {}, storagePath = path) {
  const download = vi.fn(async () => ({
    data: new Blob(['fixture'], { type: 'application/pdf' }),
    error: null,
  }));
  const row = { id: DOCUMENT_ID, user_id: USER_ID, storage_path: storagePath };
  const maybeSingle = async () => ({ data: row, error: null });
  // Preparation can read the selected document and download it, never mutate live rows.
  const from = vi.fn(() => ({ select: () => ({ eq: () => ({ maybeSingle }) }) }));
  const deps: IngestDependencies = {
    supabase: { from, storage: { from: () => ({ download }) } },
    embedTexts: async texts => texts.map(() => EMBEDDING),
    parsePdf: async () => ({ text: 'Una página de apuntes.', numpages: 2 }),
    ...overrides,
  };
  return { deps, download, from };
}

describe('runIngestDocument', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => { vi.restoreAllMocks(); });

  it('prepares the entire payload without writing a partial document', async () => {
    const { deps, from, download } = fixture();
    await expect(runIngestDocument(DOCUMENT_ID, deps)).resolves.toEqual({
      ok: true, pageCount: 2,
      chunks: [{
        content: 'Una página de apuntes.', page_number: null,
        embedding: __ingestTestUtils.serializeEmbedding(EMBEDDING),
      }],
    });
    expect(from.mock.calls).toEqual([['documents']]);
    expect(download).toHaveBeenCalledWith(path);
  });

  it('preserves extracted page order for the atomic replacement', async () => {
    const { deps } = fixture({
      parsePdf: async () => ({
        text: 'A B', numpages: 3,
        pages: [{ text: 'Primera', pageNumber: 1 }, { text: 'Última', pageNumber: 3 }],
      }),
    });
    const result = await runIngestDocument(DOCUMENT_ID, deps);
    expect(result).toMatchObject({
      ok: true, pageCount: 3,
      chunks: [{ content: 'Primera', page_number: 1 }, { content: 'Última', page_number: 3 }],
    });
  });

  it('does not download an unexpected storage path', async () => {
    const { deps, download } = fixture({}, `${USER_ID}/other.pdf`);
    await expect(runIngestDocument(DOCUMENT_ID, deps)).resolves.toMatchObject({ ok: false });
    expect(download).not.toHaveBeenCalled();
  });

  it('returns a preparation error if the PDF has no text', async () => {
    const { deps } = fixture({ parsePdf: async () => ({ text: '   ', numpages: 1 }) });
    await expect(runIngestDocument(DOCUMENT_ID, deps)).resolves.toEqual({
      ok: false, error: 'El PDF no contiene texto extraible',
    });
  });

  it('returns a preparation error if embedding fails', async () => {
    const { deps } = fixture({ embedTexts: async () => { throw new Error('OpenAI no disponible'); } });
    await expect(runIngestDocument(DOCUMENT_ID, deps)).resolves.toEqual({
      ok: false, error: 'OpenAI no disponible',
    });
  });

  it('serializa embeddings para pgvector', () => {
    expect(__ingestTestUtils.serializeEmbedding([1, 2.5, -3])).toBe('[1,2.5,-3]');
  });

  it.each([
    { name: 'wrong count', values: [] },
    { name: 'wrong dimension', values: [[0.1, 0.2]] },
    { name: 'non-finite', values: [[NaN, ...EMBEDDING.slice(1)]] },
  ])('does not offer invalid vectors for publication ($name)', async ({ values }) => {
    const { deps } = fixture({ embedTexts: async () => values });
    await expect(runIngestDocument(DOCUMENT_ID, deps)).resolves.toMatchObject({ ok: false });
  });
});
