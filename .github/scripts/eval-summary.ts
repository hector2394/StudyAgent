import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { aggregate, retrievalMetrics } from '../../evals/metrics';
import type { EvalCase } from '../../evals/types';

type Modes = { AI_PROVIDER: string; RAG_RETRIEVAL_MODE: string; RERANK_PROVIDER: string };

const score = z.number().min(0).max(1);
const time = z.number().finite().nonnegative();
const report = z.object({
  config: z.object({
    provider: z.enum(['openai', 'google']),
    retrieval_mode: z.enum(['vector', 'hybrid']),
    rerank_provider: z.enum(['none', 'llm', 'cohere']),
    dataset: z.string(),
  }),
  cases: z.array(z.object({
    case_id: z.string(),
    question: z.string(),
    has_ground_truth: z.boolean(),
    error: z.never().optional(),
    retrieval: z.object({
      recall_at_5: score, recall_at_8: score, mrr: score,
      hit_rate_at_5: score, hit_rate_at_8: score,
      retrieved_chunk_ids: z.array(z.string().uuid()),
    }),
    generation: z.object({ faithfulness: score, answer_relevancy: score, answer_text: z.string() }),
    latency: z.object({ retrieval_ms: time, generation_ms: time, judge_ms: time, total_ms: time }),
  })).min(1),
  aggregate: z.object({
    n_cases: z.number().int().positive(),
    n_with_ground_truth: z.number().int().nonnegative(),
    retrieval: z.object({
      avg_recall_at_5: score, avg_recall_at_8: score, avg_mrr: score,
      avg_hit_rate_at_5: score, avg_hit_rate_at_8: score,
    }),
    generation: z.object({ avg_faithfulness: score, avg_answer_relevancy: score }),
    latency: z.object({ avg_total_ms: time, p95_total_ms: time }),
  }),
});

// Keep free text, dataset paths and identifiers out of both public outputs.
export function summarize(raw: unknown, cases: EvalCase[], dataset: string, env: Modes) {
  const { config, aggregate: totals, cases: rows } = report.parse(raw);
  if (config.provider !== env.AI_PROVIDER || config.retrieval_mode !== env.RAG_RETRIEVAL_MODE ||
      config.rerank_provider !== env.RERANK_PROVIDER || config.dataset !== dataset) {
    throw new Error('Unexpected evaluation configuration');
  }
  if (rows.length !== cases.length || !isDeepStrictEqual(totals, aggregate(rows))) {
    throw new Error('Unexpected counts or aggregate metrics');
  }
  for (const [i, row] of rows.entries()) {
    const expected = cases[i];
    const labels = expected.ground_truth_chunk_ids;
    const scores = retrievalMetrics(row.retrieval.retrieved_chunk_ids, labels);
    if (row.case_id !== expected.id || row.question !== expected.question ||
        row.has_ground_truth !== (labels.length > 0) || !isDeepStrictEqual(row.retrieval, scores)) {
      throw new Error('Results do not match the input cases');
    }
  }
  return {
    provider: config.provider,
    retrieval_mode: config.retrieval_mode,
    rerank_provider: config.rerank_provider,
    ...totals,
    retrieval: totals.n_with_ground_truth > 0 ? totals.retrieval : null,
  };
}

export function markdown(result: ReturnType<typeof summarize>) {
  const r = result.retrieval;
  return [
    '## RAG evaluation',
    '',
    `Provider \`${result.provider}\` · retrieval \`${result.retrieval_mode}\` · reranker \`${result.rerank_provider}\``,
    `${result.n_cases} completed cases, ${result.n_with_ground_truth} with retrieval labels.`,
    '',
    '| Metric | Value |',
    '|---|---:|',
    `| Recall@5 | ${r?.avg_recall_at_5.toFixed(3) ?? 'N/A'} |`,
    `| Recall@8 | ${r?.avg_recall_at_8.toFixed(3) ?? 'N/A'} |`,
    `| MRR | ${r?.avg_mrr.toFixed(3) ?? 'N/A'} |`,
    `| Hit rate@5 | ${r?.avg_hit_rate_at_5.toFixed(3) ?? 'N/A'} |`,
    `| Hit rate@8 | ${r?.avg_hit_rate_at_8.toFixed(3) ?? 'N/A'} |`,
    `| Faithfulness | ${result.generation.avg_faithfulness.toFixed(3)} |`,
    `| Answer relevancy | ${result.generation.avg_answer_relevancy.toFixed(3)} |`,
    `| p95 total ms | ${result.latency.p95_total_ms.toFixed(0)} |`,
    `| Mean total ms | ${result.latency.avg_total_ms.toFixed(0)} |`,
  ].join('\n');
}
