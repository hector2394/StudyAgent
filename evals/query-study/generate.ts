import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { AI_CONFIG } from '../../lib/ai/config';
import { prepareQuery } from '../query-transform';

const input = z.array(z.object({
  id: z.string().regex(/^[a-f0-9]{24}$/),
  text: z.string().min(1).max(2048),
}).strict()).length(256);

const response = z.object({
  model: z.literal('studyagent-eval'),
  choices: z.tuple([z.object({
    message: z.object({ role: z.literal('assistant'), content: z.string() }),
    finish_reason: z.enum(['stop', 'length']),
  })]),
});

async function localGeneration(prompt: string, signal: AbortSignal) {
  const reply = await fetch('http://127.0.0.1:31732/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    redirect: 'error',
    signal,
    body: JSON.stringify({
      model: 'studyagent-eval',
      messages: [{ role: 'user', content: prompt }],
      temperature: 0,
      max_tokens: AI_CONFIG.evaluation.transformMaxTokens,
      seed: 2394,
    }),
  });
  if (!reply.ok) throw new Error('Local inference failed');
  const [choice] = response.parse(await reply.json()).choices;
  return { text: choice.message.content, finishReason: choice.finish_reason };
}

async function run() {
  const args = z.union([z.tuple([]), z.tuple([z.literal('--hyde-only')])]).parse(process.argv.slice(2));
  const questions = input.parse(JSON.parse(readFileSync(0, 'utf8')));
  if (new Set(questions.map(q => q.id)).size !== questions.length) throw new Error('Duplicate question');
  for (const [i, q] of questions.entries()) {
    const rewrite = args.length ? undefined : await prepareQuery(q.text, 'rewrite', localGeneration);
    const hyde = await prepareQuery(q.text, 'hyde', localGeneration);
    // A disconnected model must not masquerade as a comparison of identical inputs.
    if (rewrite?.status === 'error' || hyde.status === 'error') {
      throw new Error('Check the local model server at question ' + (i + 1));
    }
    process.stdout.write(JSON.stringify({ id: q.id, rewrite, hyde }) + '\n');
    if ((i + 1) % 16 === 0) console.error('[evals/query-study]', i + 1, 'questions');
  }
}

run().catch(error => {
  console.error('[evals/query-study]', error);
  process.exitCode = 1;
});
