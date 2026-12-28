import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, it } from 'vitest';
import { markdown, summarize } from '../../.github/scripts/eval-summary';

const settings = {
  AI_PROVIDER: 'openai', RAG_RETRIEVAL_MODE: 'vector', RERANK_PROVIDER: 'none',
};
const testCase = {
  id: 'private-id', question: 'private-question', ground_truth_answer: 'private-answer',
  ground_truth_chunk_ids: [randomUUID()], document_ids: [randomUUID()],
};
const report = {
  config: {
    provider: 'openai', retrieval_mode: 'vector', rerank_provider: 'none', dataset: 'private-path',
  },
  cases: [{
    case_id: testCase.id, question: testCase.question, has_ground_truth: true,
    retrieval: {
      recall_at_5: 1, recall_at_8: 1, mrr: 1, hit_rate_at_5: 1, hit_rate_at_8: 1,
      retrieved_chunk_ids: testCase.ground_truth_chunk_ids,
    },
    generation: { faithfulness: 0.75, answer_relevancy: 1, answer_text: 'private-response' },
    latency: { retrieval_ms: 10, generation_ms: 15, judge_ms: 12, total_ms: 37 },
  }],
  aggregate: {
    n_cases: 1, n_with_ground_truth: 1, diagnostic: 'private-details',
    retrieval: {
      avg_recall_at_5: 1, avg_recall_at_8: 1, avg_mrr: 1, avg_hit_rate_at_5: 1, avg_hit_rate_at_8: 1,
    },
    generation: { avg_faithfulness: 0.75, avg_answer_relevancy: 1, text: 'private-output' },
    latency: { avg_total_ms: 37, p95_total_ms: 37 },
  },
};

it('does not present a missing retrieval denominator as a measured zero', () => {
  const raw = structuredClone(report);
  raw.cases[0].has_ground_truth = false;
  raw.cases[0].retrieval = {
    recall_at_5: 0, recall_at_8: 0, mrr: 0, hit_rate_at_5: 0, hit_rate_at_8: 0,
    retrieved_chunk_ids: [],
  };
  raw.aggregate.n_with_ground_truth = 0;
  raw.aggregate.retrieval = {
    avg_recall_at_5: 0, avg_recall_at_8: 0, avg_mrr: 0, avg_hit_rate_at_5: 0, avg_hit_rate_at_8: 0,
  };
  const rows = [{ ...testCase, ground_truth_chunk_ids: [] }];
  const result = summarize(raw, rows, 'private-path', settings);
  expect(result.retrieval).toBeNull();
  expect(markdown(result)).toContain('| Recall@5 | N/A |');
  expect(markdown(result)).toContain('| Faithfulness | 0.750 |');
});

it('rejects misaligned cases, configuration drift and invalid metrics', () => {
  const { config, cases, aggregate } = report;
  for (const raw of [
    { ...report, config: { ...config, dataset: 'wrong' } },
    { ...report, config: { ...config, provider: 'google' } },
    { ...report, cases: [] },
    { ...report, cases: [{ case_id: testCase.id, question: testCase.question, has_ground_truth: true }] },
    { ...report, cases: [{ ...cases[0], retrieval: { ...cases[0].retrieval, retrieved_chunk_ids: [] } }] },
    { ...report, cases: [{ ...cases[0], latency: { ...cases[0].latency, total_ms: 10 } }] },
    { ...report, aggregate: { ...aggregate, generation: { ...aggregate.generation, avg_faithfulness: 0.5 } } },
    { ...report, cases: [...cases, ...cases] },
    { ...report, cases: [{ ...cases[0], case_id: 'changed' }] },
    { ...report, cases: [{ ...cases[0], question: 'changed' }] },
    { ...report, cases: [{ ...cases[0], has_ground_truth: false }] },
    { ...report, aggregate: { ...aggregate, n_with_ground_truth: 0 } },
    { ...report, aggregate: { ...aggregate, n_cases: 2 } },
    { ...report, aggregate: { ...aggregate, latency: { avg_total_ms: Infinity, p95_total_ms: 2 } } },
    { ...report, aggregate: { ...aggregate, generation: { ...aggregate.generation, avg_faithfulness: 2 } } },
  ]) {
    expect(() => summarize(raw, [testCase], 'private-path', settings)).toThrow();
  }
});

// Run the actual workflow entry point in a fresh checkout with only a local runner fixture.
function invoke(input: string, behavior = 'complete', overrides = {}) {
  const root = mkdtempSync(join(tmpdir(), 'studyagent ci '));
  try {
    const dir = join(root, 'evals');
    const results = join(dir, 'results');
    mkdirSync(results, { recursive: true });
    const output = join(root, 'studyagent-eval.json');
    const marker = join(root, 'ran');
    writeFileSync(join(dir, 'dataset.jsonl'), '// template only');
    if (behavior === 'stale') writeFileSync(join(results, 'old.json'), '{}');
    writeFileSync(join(dir, 'runner.ts'), `
      import { writeFileSync, readFileSync } from 'node:fs';
      import { relative } from 'node:path';
      writeFileSync('ran', '');
      console.log('private-diagnostic');
      console.error('private-error');
      const mode = ${JSON.stringify(behavior)};
      const data = ${JSON.stringify(report)};
      const rows = readFileSync(process.argv[2], 'utf8');
      if (process.env.EVAL_DATASET_BASE64 || !rows.includes('private-question')) process.exit(1);
      data.config.dataset = relative(process.cwd(), process.argv[2]);
      if (mode === 'failed') process.exit(1);
      if (mode === 'partial') data.cases[0].error = 'private-error';
      if (mode === 'ambiguous') writeFileSync('evals/results/other.json', '{}');
      if (mode !== 'missing') writeFileSync('evals/results/result.json', JSON.stringify(data));
    `);
    const loader = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
    const script = resolve(__dirname, '../../.github/scripts/run-eval.mjs');
    const child = spawnSync(process.execPath, ['--import', loader, script], {
      cwd: root, encoding: 'utf8', timeout: 20_000,
      env: {
        ...settings, NODE_ENV: 'test', RUNNER_TEMP: root, GITHUB_ACTIONS: 'true',
        NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:1', SUPABASE_SERVICE_ROLE_KEY: 'private-db',
        OPENAI_API_KEY: 'private-model', EVAL_DATASET_BASE64: input, ...overrides,
      },
    });
    if (child.error) throw child.error;
    const artifact = existsSync(output) ? readFileSync(output, 'utf8') : '';
    expect(child.stdout + child.stderr + artifact).not.toContain('private-');
    expect(readdirSync(root).filter(name => name.startsWith('studyagent-') && name !== 'studyagent-eval.json')).toEqual([]);
    return { exit: child.status, ran: existsSync(marker), artifact, stdout: child.stdout };
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
}

const encode = (text: string) => Buffer.from(text).toString('base64');
const line = JSON.stringify(testCase);
const input = encode('// fixture\r\n' + line);

it('publishes only the validated aggregate from a complete run', () => {
  const result = invoke(input);
  expect(result.exit).toBe(0);
  expect(result.stdout).toContain('| Recall@8 | 1.000 |');
  expect(JSON.parse(result.artifact)).toEqual(summarize(report, [testCase], 'private-path', settings));
}, 30_000);

it.each([
  ['empty', '', {}],
  ['invalid base64', '!', {}],
  ['malformed JSON', encode('private-bad-json'), {}],
  ['invalid case', encode('{}'), {}],
  ['duplicate ID', encode(line + '\n' + line), {}],
  ['missing credential', input, { OPENAI_API_KEY: '' }],
  ['stale', input, {}],
] as const)('rejects %s before invoking the runner', (mode, data, overrides) => {
  expect(invoke(data, mode, overrides)).toEqual({ exit: 1, ran: false, artifact: '', stdout: '' });
}, 30_000);

it.each(['partial', 'failed', 'missing', 'ambiguous'])('rejects a run marked %s', mode => {
  expect(invoke(input, mode)).toEqual({ exit: 1, ran: true, artifact: '', stdout: '' });
}, 30_000);
