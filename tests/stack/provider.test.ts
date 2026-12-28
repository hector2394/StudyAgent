import { describe, expect, it, vi } from 'vitest';
import { AI_CONFIG } from '../../lib/ai/config';
import { stackFetch, answer, appUrl, apiUrl } from './provider';

const endpoint = 'https://api.openai.com/v1/';
const rpc = apiUrl + '/rest/v1/rpc/match_chunks';
const chunk = {
  id: crypto.randomUUID(),
  document_id: crypto.randomUUID(),
  page_number: 1,
  content: 'The Aurora study method has three steps: retrieve, explain, and verify.',
};
const source = { ...chunk, chunk_id: chunk.id, document_title: 'studyagent-demo.pdf' };
const observation = { chunks: [chunk], sources: [source] };

function post(body: unknown) {
  return { method: 'POST', body: JSON.stringify(body) };
}

function chat(result?: unknown, name = 'search_documents') {
  const messages = result === undefined
    ? [{ role: 'user', content: 'Aurora' }]
    : [{ role: 'tool', tool_call_id: 'call_aurora', content: JSON.stringify(result) }];
  return post({ stream: true, messages, tools: [{ function: { name } }] });
}

describe('isolated provider transport', () => {
  it('only forwards loopback requests and prevents automatic redirects', async () => {
    const network = vi.fn(async () => new Response('local'));
    const send = stackFetch(network);
    await send(appUrl);
    await send(apiUrl);
    expect(network).toHaveBeenCalledWith(apiUrl, { redirect: 'error' });
    for (const url of [apiUrl + '@example.org', 'https://example.org', endpoint + 'files']) {
      await expect(send(url, post({}))).rejects.toThrow();
    }
    expect(network).toHaveBeenCalledTimes(2);
  });

  it('returns a unit vector per input and rejects malformed batches', async () => {
    const send = stackFetch(vi.fn());
    const url = endpoint + 'embeddings';
    const response = await send(url, post({ input: ['a', 'b'] }));
    const vector = Array(AI_CONFIG.embeddingDimensions).fill(0);
    vector[0] = 1;
    expect(await response.json()).toMatchObject({
      data: [{ index: 0, embedding: vector }, { index: 1, embedding: vector }],
    });
    await expect(send(url, post({ input: [] }))).rejects.toThrow();
  });

  it('requires the page returned by the real RPC in this search turn', async () => {
    const send = stackFetch(async () => Response.json([chunk]));
    const url = endpoint + 'chat/completions';
    await expect(send(url, chat(undefined, 'generate_quiz'))).rejects.toThrow();
    expect(await (await send(url, chat())).text()).toContain('search_documents');
    await expect(send(url, chat(observation))).rejects.toThrow();
    await send(rpc, post({}));
    for (const result of [
      { chunks: [], sources: [] },
      { ...observation, message: 'fallback' },
      { ...observation, sources: [{ ...source, page_number: 2 }] },
      { ...observation, chunks: [{ ...chunk, id: crypto.randomUUID() }] },
      { ...observation, chunks: [{ ...chunk, content: 'Unrelated' }] },
    ]) {
      await expect(send(url, chat(result))).rejects.toThrow();
    }
    expect(await (await send(url, chat(observation))).text()).toContain(answer);
    await send(url, chat());
    await expect(send(url, chat(observation))).rejects.toThrow();
  });

  it('accepts a PDF text item boundary just before the period', async () => {
    const extracted = { ...chunk, content: chunk.content.replace('verify.', 'verify .') };
    const send = stackFetch(async () => Response.json([extracted]));
    const url = endpoint + 'chat/completions';
    await send(url, chat());
    await send(rpc, post({}));
    const result = await send(url, chat({ chunks: [extracted], sources: [source] }));
    expect(await result.text()).toContain(answer);
  });
});
