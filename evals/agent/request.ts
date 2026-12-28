import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Choice } from './cases';

const request = z.object({
  messages: z.array(z.object({ role: z.string() }).passthrough()).min(1),
  tools: z.array(z.object({
    type: z.literal('function'),
    function: z.object({ name: z.string() }).passthrough(),
  })).optional(),
  tool_choice: z.unknown().optional(),
  stream: z.boolean().optional(),
  stream_options: z.unknown().optional(),
  max_tokens: z.number().int().positive().optional(),
  response_format: z.unknown().optional(),
});

export function messageDigest(messages: { role: string; content?: unknown }[]) {
  const pairs = messages.map(m => [m.role, m.content]);
  return createHash('sha256').update(JSON.stringify(pairs)).digest('hex');
}

export function generation(input: unknown, choice: Choice) {
  const body = request.parse(input);
  const digest = messageDigest(body.messages);
  const last = body.messages.at(-1);
  if (choice === 'first' && last?.role === 'user' &&
      body.tools?.some(t => t.function.name === 'search_documents')) {
    const question = z.string().regex(/^¿[^?]+\?/).parse(last.content);
    return { digest, query: question.slice(0, question.indexOf('?') + 1) };
  }
  return { digest, body: { ...body, model: 'studyagent-eval', seed: 2394, temperature: 0 } };
}

// Replace only the initial tool decision. The SDK executes the search
// and sends the observation back to the local model for the next step.
export function searchDecision(query: string) {
  const call = {
    index: 0, id: 'call_initial', type: 'function',
    function: { name: 'search_documents', arguments: JSON.stringify({ query }) },
  };
  const frame = (delta: object, reason: string | null) =>
    'data: ' + JSON.stringify({
      id: 'chatcmpl-initial', object: 'chat.completion.chunk', model: 'studyagent-eval',
      created: 1, choices: [{ index: 0, delta, finish_reason: reason }],
    }) + '\n\n';
  return new Response(
    frame({ role: 'assistant', tool_calls: [call] }, null) +
    frame({}, 'tool_calls') + 'data: [DONE]\n\n',
    { headers: { 'Content-Type': 'text/event-stream' } }
  );
}
