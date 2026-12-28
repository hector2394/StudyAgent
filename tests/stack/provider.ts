import { z } from 'zod';
import { AI_CONFIG } from '../../lib/ai/config';

export const apiUrl = 'http://127.0.0.1:54321';
export const appUrl = 'http://127.0.0.1:31731';
export const answer = 'El método Aurora propone recuperar, explicar y verificar.';
const callId = 'call_aurora';

const page = z.object({ document_id: z.string().uuid(), page_number: z.literal(1) });
const chunk = page.extend({
  id: z.string().uuid(),
  // The PDF can put the final period in a separate text item.
  content: z.string().refine(text =>
    /The Aurora study method has three steps: retrieve, explain, and verify ?\./.test(text.replace(/\s+/g, ' '))
  ),
});
const observation = z.object({
  chunks: z.tuple([chunk]),
  sources: z.tuple([page.extend({
    chunk_id: z.string().uuid(), document_title: z.literal('studyagent-demo.pdf'),
  })]),
  message: z.never().optional(),
});
const chat = z.object({
  stream: z.literal(true),
  tools: z.array(z.object({ function: z.object({ name: z.string() }) }))
    .refine(tools => tools.some(tool => tool.function.name === 'search_documents')),
  messages: z.array(z.object({ role: z.string(), tool_call_id: z.string().optional(), content: z.unknown() })),
});

function completion(finished: boolean) {
  const delta = finished ? { content: answer } : {
    tool_calls: [{
      index: 0, id: callId, type: 'function',
      function: { name: 'search_documents', arguments: JSON.stringify({ query: 'pasos del método Aurora' }) },
    }],
  };
  const event = (part: object, reason: string | null) =>
    'data: ' + JSON.stringify({
      id: 'chatcmpl-aurora', object: 'chat.completion.chunk', model: AI_CONFIG.chatModel,
      created: 1, choices: [{ index: 0, delta: part, finish_reason: reason }],
    }) + '\n\n';
  return new Response(
    event({ role: 'assistant', ...delta }, null) +
    event({}, finished ? 'stop' : 'tool_calls') + 'data: [DONE]\n\n',
    { headers: { 'Content-Type': 'text/event-stream' } }
  );
}

// One conversation in an isolated Next process. Inspect a clone of the real
// PostgREST response so fabricated or fallback-only evidence cannot pass.
export function stackFetch(forward: typeof fetch): typeof fetch {
  let match: z.infer<typeof chunk> | undefined;
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.origin === apiUrl || url.origin === appUrl) {
      const response = await forward(input, { ...init, redirect: 'error' });
      if (url.origin === apiUrl && url.pathname === '/rest/v1/rpc/match_chunks') {
        match = response.ok ? z.tuple([chunk]).parse(await response.clone().json())[0] : undefined;
      }
      return response;
    }

    const request = new Request(input, init);
    if (url.origin !== 'https://api.openai.com' || request.method !== 'POST') {
      throw new Error('Unexpected non-local fetch');
    }
    if (url.pathname === '/v1/embeddings') {
      const batch = z.object({ input: z.array(z.string().min(1)).min(1) }).parse(await request.json());
      const embedding = Array.from({ length: AI_CONFIG.embeddingDimensions }, (_, i) => i === 0 ? 1 : 0);
      return Response.json({
        data: batch.input.map((_, index) => ({ index, embedding, object: 'embedding' })),
        model: AI_CONFIG.embeddingModel, usage: { prompt_tokens: 1, total_tokens: 1 },
      });
    }
    if (url.pathname !== '/v1/chat/completions') throw new Error('Unexpected provider request');
    const last = chat.parse(await request.json()).messages.at(-1);
    if (last?.role === 'user') {
      match = undefined;
      return completion(false);
    }
    if (last?.role !== 'tool' || last.tool_call_id !== callId || !match) {
      throw new Error('Missing search result');
    }
    const { chunks: [row], sources: [source] } = observation.parse(JSON.parse(z.string().parse(last.content)));
    if (match.id !== row.id || row.id !== source.chunk_id || match.content !== row.content ||
        match.document_id !== row.document_id || row.document_id !== source.document_id) {
      throw new Error('Inconsistent search evidence');
    }
    return completion(true);
  };
}
