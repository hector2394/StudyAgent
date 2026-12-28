import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { z } from 'zod';
import { evalCaseSchema } from '../../evals/types.ts';
import { markdown, summarize } from './eval-summary.ts';

const settings = z.object({
  NEXT_PUBLIC_SUPABASE_URL: z.string().url(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),
  OPENAI_API_KEY: z.string().min(1),
  AI_PROVIDER: z.enum(['openai', 'google']),
  RAG_RETRIEVAL_MODE: z.enum(['vector', 'hybrid']),
  RERANK_PROVIDER: z.enum(['none', 'llm', 'cohere']),
  GOOGLE_GENERATIVE_AI_API_KEY: z.string().optional(),
  COHERE_API_KEY: z.string().optional(),
}).refine(e => e.AI_PROVIDER !== 'google' || e.GOOGLE_GENERATIVE_AI_API_KEY)
  .refine(e => e.RERANK_PROVIDER !== 'cohere' || e.COHERE_API_KEY);

async function readCases(encoded) {
  const bytes = encoded
    ? Buffer.from(z.string().base64().parse(encoded), 'base64')
    : await readFile('evals/dataset.jsonl');
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const rows = text.split(/\r?\n/).map(line => line.trim())
    .filter(line => line && !line.startsWith('//'))
    .map(line => evalCaseSchema.parse(JSON.parse(line)));
  if (!rows.length || new Set(rows.map(row => row.id)).size !== rows.length) {
    throw new Error('Empty dataset or duplicate case IDs');
  }
  return rows;
}

async function reports() {
  return (await readdir('evals/results', { withFileTypes: true }))
    .filter(entry => entry.name.endsWith('.json'));
}

let phase = 'Check the manual workflow settings and required secrets.';

async function main() {
  const env = settings.parse(process.env);
  const { RUNNER_TEMP: temp } = z.object({
    GITHUB_ACTIONS: z.literal('true'),
    RUNNER_TEMP: z.string().min(1),
  }).parse(process.env);
  phase = 'Provide valid UTF-8 JSONL with at least one case and unique IDs.';
  const cases = await readCases(process.env.EVAL_DATASET_BASE64);
  phase = 'Use a clean checkout without earlier evaluation reports.';
  await mkdir('evals/results', { recursive: true });
  if ((await reports()).length) throw new Error('Stale report');

  phase = 'The evaluation process did not finish. Check the dataset and provider settings.';
  const dir = await mkdtemp(join(temp, 'studyagent-'));
  const dataset = join(dir, 'cases.jsonl');
  try {
    await writeFile(dataset, cases.map(row => JSON.stringify(row)).join('\n'), { mode: 0o600 });
    // The local runner prints per-case diagnostics that can contain private text.
    const child = spawnSync(process.execPath, [
      '--experimental-websocket', '--import', import.meta.resolve('tsx'), 'evals/runner.ts', dataset,
    ], { env, stdio: 'ignore' });
    if (child.status !== 0) throw new Error('Runner failed');

    phase = 'Expected one complete report with every case successful. Inspect failures locally.';
    const files = await reports();
    if (files.length !== 1 || !files[0].isFile()) throw new Error('Missing or ambiguous report');
    const raw = JSON.parse(await readFile(join('evals/results', files[0].name), 'utf8'));
    const output = summarize(raw, cases, relative(process.cwd(), dataset), env);
    phase = 'Could not write the aggregate evaluation result.';
    await writeFile(join(temp, 'studyagent-eval.json'), JSON.stringify(output, null, 2) + '\n', {
      flag: 'wx',
    });
    console.log(markdown(output));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

main().catch(() => {
  // Parsing errors and upstream error messages may include fragments of the dataset.
  console.error(`[evals/ci] ${phase}`);
  process.exitCode = 1;
});
