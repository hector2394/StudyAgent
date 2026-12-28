import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { z } from 'zod';
import { planSummary, summarize } from '../../lib/ai/summary';
import { reports } from './fixtures';

const reply = z.object({
  model: z.literal('studyagent-eval'),
  choices: z.tuple([z.object({
    message: z.object({ content: z.string().max(16384) }),
    finish_reason: z.enum(['stop', 'length']),
  })]),
  usage: z.object({
    prompt_tokens: z.number().int().positive(),
    completion_tokens: z.number().int().nonnegative(),
  }),
});

async function compare() {
  const args = z.union([z.tuple([]), z.tuple([z.literal('--rotate')])]).parse(process.argv.slice(2));
  const rotated = args.length === 1;
  const corpus = reports(rotated);
  const results = [];
  for (const [i, report] of corpus.entries()) {
    for (const hierarchical of [i % 2 !== 0, i % 2 === 0]) {
      const mode = hierarchical ? 'hierarchical' : 'direct';
      const parts = planSummary(report.chunks, hierarchical);
      if (!parts || (parts.length > 1) !== hierarchical) throw new Error('Unexpected input size');
      const calls: {
        digest: string;
        input: number;
        output: number;
        stop: string;
      }[] = [];
      const start = Date.now();
      // Isolate compression losses from the separate 40-second production deadline.
      const summary = await summarize(parts, 'long', AbortSignal.timeout(600_000), async request => {
        const response = await fetch('http://127.0.0.1:31732/v1/chat/completions', {
          method: 'POST',
          redirect: 'error',
          signal: request.abortSignal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: 'studyagent-eval',
            messages: [{ role: 'user', content: request.prompt }],
            temperature: 0,
            seed: 2394,
            max_tokens: request.maxTokens,
          }),
        });
        if (!response.ok) throw new Error('Local generation failed');
        const { choices: [choice], usage } = reply.parse(await response.json());
        const input = usage.prompt_tokens;
        const output = usage.completion_tokens;
        calls.push({
          digest: createHash('sha256').update(request.prompt).digest('hex'),
          input, output, stop: choice.finish_reason,
        });
        return {
          text: choice.message.content,
          finishReason: choice.finish_reason,
          usage: { promptTokens: input, completionTokens: output },
        };
      });
      const elapsedMs = Date.now() - start;
      results.push({ name: report.name, mode, calls, elapsedMs, summary });
      console.error('[evals/summary]', mode, 'document', i + 1, elapsedMs, 'ms');
    }
  }
  mkdirSync('evals/results/summaries', { recursive: true });
  const file = rotated ? 'rotated.json' : 'results.json';
  writeFileSync('evals/results/summaries/' + file, JSON.stringify(results, null, 2) + '\n');
  if (results.some(row => row.summary === null)) throw new Error('Incomplete run. Inspect calls in the output.');
}

compare().catch(() => {
  console.error('[evals/summary] Comparison failed. Check the fixture, local server and results.');
  process.exitCode = 1;
});
