import { execFileSync } from 'node:child_process';
import { z } from 'zod';
import { AI_CONFIG } from '../../lib/ai/config';
import { event } from './records';
import { choices } from './cases';
import { generation, searchDecision } from './request';

const env = z.object({
  NEXT_PUBLIC_SUPABASE_URL: z.literal('http://127.0.0.1:55421'),
  OPENAI_API_KEY: z.literal('local-agent-study'),
  EVAL_AGENT_CHOICE: z.enum(choices),
}).parse(process.env);
const network = globalThis.fetch;

globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.origin === env.NEXT_PUBLIC_SUPABASE_URL) {
    const response = await network(input, { ...init, redirect: 'error' });
    if (/^\/rest\/v1\/rpc\/match_chunks(_hybrid)?$/.test(url.pathname)) {
      const mode = url.pathname.endsWith('_hybrid') ? 'hybrid' : 'vector';
      const hits = z.array(z.unknown()).parse(await response.clone().json()).length;
      process.send?.(event.parse({ type: 'rpc', mode, hits }));
    }
    return response;
  }

  const request = new Request(input, init);
  if (url.origin !== 'https://api.openai.com' || request.method !== 'POST') {
    throw new Error('Unexpected non-local fetch');
  }

  if (url.pathname === '/v1/embeddings') {
    const { input: texts } = z.object({ input: z.array(z.string()).min(1).max(100) }).parse(await request.json());
    const raw = execFileSync('python', ['evals/agent/encode.py'], {
      input: JSON.stringify(texts), encoding: 'utf8', windowsHide: true,
      timeout: 90_000, maxBuffer: 8 * 1024 * 1024,
    });
    const vector = z.array(z.number().finite()).length(AI_CONFIG.embeddingDimensions);
    const vectors = z.array(vector).length(texts.length).parse(JSON.parse(raw));
    return Response.json({
      data: vectors.map((embedding, index) => ({ embedding, index, object: 'embedding' })),
      usage: { prompt_tokens: 0, total_tokens: 0 },
    });
  }
  if (url.pathname !== '/v1/chat/completions') throw new Error('Unexpected provider request');
  const { body, query, digest } = generation(await request.json(), env.EVAL_AGENT_CHOICE);
  process.send?.(event.parse({ type: 'decision', preset: query !== undefined, digest }));
  if (query !== undefined) return searchDecision(query);

  // Send only generation fields. No SDK credentials or incoming headers.
  return network('http://127.0.0.1:31732/v1/chat/completions', {
    method: 'POST', redirect: 'error', signal: request.signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
};
