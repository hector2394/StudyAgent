import type { SupabaseClient } from '@supabase/supabase-js';
import { generateText } from 'ai';
import { afterEach, expect, it, vi } from 'vitest';
import { runPipeline } from '../pipeline';
import { retrieve } from '../../lib/ai/retrieval';

const ranking = vi.hoisted(() => ({ provider: 'cohere', indices: [] as number[] }));
vi.mock('ai', () => ({
  generateText: vi.fn(async () => ({ text: 'answer' })),
  generateObject: async () => ({
    object: { scores: ranking.indices.map((index, i) => ({ index, score: i < 8 ? 10 : 1 })) },
  }),
}));
vi.mock('../../lib/ai/embeddings', () => ({ embedQuery: async () => [1, 0] }));
vi.mock('../../lib/ai/provider', () => ({ getChatModel: () => 'fixture' }));
vi.mock('../../lib/ai/config', async (importOriginal) => {
  const { AI_CONFIG } = await importOriginal<typeof import('../../lib/ai/config')>();
  return { AI_CONFIG: { ...AI_CONFIG, rag: { ...AI_CONFIG.rag, get rerankProvider() { return ranking.provider; } } } };
});

const chunks = ['one', 'two'].map((id, chunk_index) => ({
  id, document_id: 'doc', chunk_index, content: id, page_number: 1, similarity: 0.9,
}));
const db = { rpc: async () => ({ data: chunks, error: null }) };
const evaluate = () => runPipeline(db as unknown as SupabaseClient, 'user', 'q', ['doc']);

function respond(status: number, indexes: number[]) {
  vi.stubEnv('COHERE_API_KEY', 'fixture');
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({
    results: indexes.map(index => ({ index, relevance_score: 1 })),
    message: 'private-provider-details',
  }, { status })));
}

afterEach(() => {
  ranking.provider = 'cohere';
  ranking.indices = [];
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it('keeps the original order in the app but fails the evaluation if the reranker rejects a request', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  respond(401, []);
  const rows = await retrieve(db, { query: 'q', userId: 'user', documentIds: ['doc'], topK: 1 });
  expect(rows).toEqual([chunks[0]]);
  await expect(evaluate()).rejects.toThrow(/^Reranking failed$/);
  expect(generateText).not.toHaveBeenCalled();
});

it.each([{ indices: [0] }, { indices: [1, 1] }, { indices: [1, 3] }, { indices: [0, 1, 3] }])(
  'rejects incomplete or repeated results $indices', async ({ indices }) => {
    respond(200, indices);
    await expect(evaluate()).rejects.toThrow(/^Reranking failed$/);
    expect(generateText).not.toHaveBeenCalled();
  }
);

it('scores the returned order when the reranker succeeds', async () => {
  respond(200, [1, 0]);
  const result = await evaluate();
  expect(result.retrieved.map(chunk => chunk.id)).toEqual(['two', 'one']);
  expect(generateText).toHaveBeenCalledOnce();
});

const pool = Array.from({ length: 24 }, (_, i) => ({ ...chunks[0], id: String(i) }));
const all = pool.map((_, i) => i + 1);
const evaluatePool = () => runPipeline(
  { rpc: async () => ({ data: pool, error: null }) } as unknown as SupabaseClient,
  'user', 'q', ['doc']
);

it.each([
  { name: 'missing', indices: all.slice(0, 8) },
  { name: 'duplicate', indices: [...all.slice(0, 8), ...Array<number>(16).fill(1)] },
  { name: 'out-of-range', indices: [...all.slice(0, -1), 25] },
])('fails on $name LLM scores even if the top eight look valid', async ({ indices }) => {
  ranking.provider = 'llm';
  ranking.indices = indices;
  await expect(evaluatePool()).rejects.toThrow(/^Reranking failed$/);
  expect(generateText).not.toHaveBeenCalled();
});

it('requires scores for the full LLM pool and only the requested top N for Cohere', async () => {
  ranking.provider = 'llm';
  ranking.indices = all;
  const result = await evaluatePool();
  expect(new Set(result.retrieved.map(chunk => chunk.id)).size).toBe(8);
  ranking.provider = 'cohere';
  const indices = [23, 0, 14, 1, 2, 9, 20, 7];
  respond(200, indices);
  expect((await evaluatePool()).retrieved.map(chunk => chunk.id)).toEqual(indices.map(String));
});
