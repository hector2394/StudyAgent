import { afterEach, describe, expect, it, vi } from 'vitest';
import { generateText } from 'ai';
import { prepareQuery } from '../query-transform';
import { embedQuery } from '../../lib/ai/embeddings';

vi.mock('ai', () => ({ generateText: vi.fn() }));
vi.mock('../../lib/ai/provider', () => ({ getChatModel: vi.fn() }));
vi.mock('../../lib/ai/embeddings', () => ({ embedQuery: vi.fn() }));

const original = 'How long is an Aurora session?';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

describe('evaluation query transforms', () => {
  it.each([
    [undefined, 'none'], ['misspelled', 'none'], ['none', 'none'], ['rewrite', 'rewrite'], ['hyde', 'hyde'],
  ])('reads %s from the evaluation environment', async (value, expected) => {
    vi.stubEnv('EVAL_QUERY_TRANSFORM', value);
    vi.resetModules();
    const { AI_CONFIG: config } = await import('../../lib/ai/config');
    expect(config.evaluation.queryTransform).toBe(expected);
  });

  it('uses the question without generating anything by default', async () => {
    const complete = vi.fn();
    expect(await prepareQuery(original, 'none', complete)).toEqual({ text: original, status: 'direct' });
    expect(complete).not.toHaveBeenCalled();
  });

  it.each(['rewrite', 'hyde'] as const)('builds a bounded %s request with the quoted question', async mode => {
    const complete = vi.fn().mockResolvedValue({ finishReason: 'stop', text: '  Aurora study session length  ' });
    expect(await prepareQuery(original, mode, complete)).toEqual({
      text: 'Aurora study session length', status: 'changed',
    });
    const [prompt, signal] = complete.mock.calls[0];
    expect(prompt).toContain(mode === 'rewrite' ? 'search query' : 'hypothetical encyclopedia passage');
    expect(prompt).toContain(JSON.stringify(original));
    expect(signal).toBeInstanceOf(AbortSignal);
  });

  it.each([
    ['stop', '  '], ['length', 'An incomplete line'], ['stop', 'one\ntwo'], ['stop', 'x'.repeat(601)],
    ['stop', '{"text":"query"}'], ['stop', '<tool>'], ['stop', '["query"]'],
  ])('keeps the original question for invalid output', async (finishReason, text) => {
    const actual = await prepareQuery(original, 'hyde', async () => ({ finishReason, text }));
    expect(actual).toEqual({ text: original, status: 'invalid' });
  });

  it('counts failures and unchanged text separately without exposing provider details', async () => {
    const failed = await prepareQuery(original, 'rewrite', async () => { throw new Error('test-only detail'); });
    expect(failed).toEqual({ text: original, status: 'error' });
    const same = await prepareQuery(original, 'rewrite', async () => ({ finishReason: 'stop', text: original }));
    expect(same).toEqual({ text: original, status: 'unchanged' });
  });
});

it('reranks candidates against the original question even when embedding a rewrite', async () => {
  const { retrieve } = await import('../../lib/ai/retrieval');
  const rpc = vi.fn(async () => ({
    data: [{ id: 'hit', document_id: 'doc', chunk_index: 0, page_number: 1, content: 'Evidence', similarity: 1 }],
    error: null,
  }));
  const rerank = vi.fn().mockResolvedValue([]);
  vi.mocked(embedQuery).mockResolvedValue([0.3, 0.1]);
  await retrieve({ rpc }, {
    query: original,
    embeddingQuery: 'Aurora duration',
    userId: 'owner',
    documentIds: ['doc'],
    topK: 5,
    mode: 'vector',
    reranker: { rerank },
  });
  expect(embedQuery).toHaveBeenCalledWith('Aurora duration');
  expect(rerank).toHaveBeenCalledWith({
    query: original, topK: 5, documents: [{ id: 'hit', content: 'Evidence' }],
  });
});

it('keeps the original for keyword search and answers, with no hypothesis in the context', async () => {
  const hypothesis = 'An Aurora session might take two hours.';
  const source = 'A session lasts 25 minutes.';
  const completion = vi.fn()
    .mockResolvedValueOnce({ text: hypothesis, finishReason: 'stop' })
    .mockResolvedValueOnce({ text: '25 minutes', finishReason: 'stop' });
  vi.mocked(generateText).mockImplementation(completion);
  vi.mocked(embedQuery).mockResolvedValue([0.1, 0.2]);
  const rpc = vi.fn().mockResolvedValue({
    data: [{ id: 'chunk', document_id: 'doc', content: source, chunk_index: 0, page_number: 1, similarity: 1 }],
    error: null,
  });
  vi.stubEnv('EVAL_QUERY_TRANSFORM', 'hyde');
  vi.stubEnv('RERANK_PROVIDER', 'none');
  vi.resetModules();
  const { runPipeline } = await import('../pipeline');
  const output = await runPipeline({ rpc } as unknown as Parameters<typeof runPipeline>[0],
    'owner', original, ['doc'], 'hybrid');
  expect(completion).toHaveBeenCalledTimes(2);
  expect(completion.mock.calls[0][0].prompt).not.toContain(source);
  expect(embedQuery).toHaveBeenCalledWith(hypothesis);
  expect(rpc).toHaveBeenCalledWith('match_chunks_hybrid', expect.objectContaining({
    query_text: original, p_document_ids: ['doc'], p_user_id: 'owner',
  }));
  expect(output.transformStatus).toBe('changed');
  expect(output.contextText).toContain(source);
  expect(output.contextText).not.toContain(hypothesis);
  const answerPrompt = completion.mock.calls[1][0].prompt;
  expect(answerPrompt).toContain(original);
  expect(answerPrompt).toContain(source);
  expect(answerPrompt).not.toContain(hypothesis);
});
