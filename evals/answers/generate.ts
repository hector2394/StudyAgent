import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { z } from 'zod';
import { buildCitedAnswerPrompt } from '../../lib/ai/prompts';
import { digest, scoreReply, textualAlternative } from './score';

const requests = z.array(z.object({
  question: z.string().min(1).max(2048),
  passages: z.array(z.string().min(1).max(8192)).length(5),
}).strict()).length(512);

const completion = z.object({
  model: z.literal('studyagent-eval'),
  choices: z.tuple([z.object({
    message: z.object({ role: z.literal('assistant'), content: z.string().max(16384) }),
    finish_reason: z.enum(['stop', 'length']),
  })]),
  usage: z.object({
    prompt_tokens: z.number().int().positive(),
    completion_tokens: z.number().int().nonnegative(),
  }),
});

const replyFormat = {
  type: 'json_schema',
  json_schema: {
    name: 'cited_answer',
    strict: true,
    schema: {
      type: 'object',
      properties: {
        answer: { type: 'string' },
        sources: {
          type: 'array',
          items: { type: 'integer', enum: [1, 2, 3, 4, 5] },
          maxItems: 5,
        },
      },
      required: ['answer', 'sources'],
      additionalProperties: false,
    },
  },
};

const args = z.union([z.tuple([]), z.tuple([z.literal('--constrained')])]).parse(process.argv.slice(2));
const constrained = args.length === 1;
const cache = constrained ? 'evals/results/answers/constrained' : 'evals/results/answers';
const recorded = z.object({ input: z.string(), reply: completion }).strict();

async function complete(index: number, body: string) {
  const file = cache + '/' + index + '.json';
  const input = digest(body);
  if (existsSync(file)) {
    const saved = recorded.parse(JSON.parse(readFileSync(file, 'utf8')));
    if (saved.input !== input) throw new Error('Different cached input');
    return saved;
  }
  const response = await fetch('http://127.0.0.1:31732/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
    redirect: 'error',
    signal: AbortSignal.timeout(600_000),
  });
  if (!response.ok) throw new Error('Local inference failed');
  const reply = completion.parse(await response.json());
  const saved = { input, reply };
  writeFileSync(file, JSON.stringify(saved), { flag: 'wx' });
  return saved;
}

async function run() {
  const rows = requests.parse(JSON.parse(readFileSync(0, 'utf8')));
  mkdirSync(cache, { recursive: true });
  for (const [i, row] of rows.entries()) {
    const content = buildCitedAnswerPrompt(row.question, row.passages);
    const { input, reply } = await complete(i, JSON.stringify({
      model: 'studyagent-eval',
      messages: [{ role: 'user', content }],
      temperature: 0,
      seed: 2394,
      max_tokens: 128,
      ...(constrained ? { response_format: replyFormat } : {}),
    }));
    const [choice] = reply.choices;
    const result = scoreReply(choice.message.content, choice.finish_reason);
    const textual = !constrained && result.status === 'invalid'
      ? textualAlternative(choice.message.content)
      : undefined;
    process.stdout.write(JSON.stringify({ input, ...result, textual }) + '\n');
    if ((i + 1) % 32 === 0) console.error('[evals/answers] Completed', i + 1, 'of', rows.length);
  }
}

run().catch(() => {
  console.error('[evals/answers] Check the input, local server and cached requests in', cache);
  process.exitCode = 1;
});
