/**
 * Tipos y schemas zod del harness de evaluación.
 *
 * Mantén `evalCaseSchema` como contrato del dataset: cualquier campo nuevo
 * implica también migrar `evals/dataset.jsonl` y la documentación.
 */

import { z } from 'zod';
import { queryTransformSchema } from '../lib/ai/config';

export const evalCaseSchema = z.object({
  id: z.string().min(1),
  question: z.string().min(1),
  ground_truth_answer: z.string().min(1),
  ground_truth_chunk_ids: z.array(z.string().uuid()).default([]),
  document_ids: z.array(z.string().uuid()).min(1),
});

export type EvalCase = z.infer<typeof evalCaseSchema>;

const score = z.number().min(0).max(1);
const milliseconds = z.number().finite().nonnegative();
const status = z.enum(['direct', 'changed', 'unchanged', 'invalid', 'error']);

const caseResult = z.object({
  case_id: z.string().min(1),
  question: z.string().min(1),
  transform_status: status.nullish(),
  has_ground_truth: z.boolean(),
  retrieval: z.object({
    recall_at_5: score,
    recall_at_8: score,
    mrr: score,
    hit_rate_at_5: score,
    hit_rate_at_8: score,
    retrieved_chunk_ids: z.array(z.string()),
  }),
  generation: z.object({
    faithfulness: score,
    answer_relevancy: score,
    answer_text: z.string(),
  }),
  latency: z.object({
    retrieval_ms: milliseconds,
    generation_ms: milliseconds,
    judge_ms: milliseconds,
    total_ms: milliseconds,
  }),
  error: z.string().nullish(),
});

const aggregate = z.object({
  n_cases: z.number().int().nonnegative(),
  n_with_ground_truth: z.number().int().nonnegative(),
  retrieval: z.object({
    avg_recall_at_5: score,
    avg_recall_at_8: score,
    avg_mrr: score,
    avg_hit_rate_at_5: score,
    avg_hit_rate_at_8: score,
  }),
  generation: z.object({
    avg_faithfulness: score,
    avg_answer_relevancy: score,
  }),
  latency: z.object({
    avg_total_ms: milliseconds,
    p95_total_ms: milliseconds,
  }),
});

const currentReport = z.object({
  timestamp: z.string().min(1),
  config: z.object({
    provider: z.enum(['openai', 'google']),
    chat_model: z.string().min(1),
    embedding_model: z.string().min(1),
    embedding_dimensions: z.number().int().positive(),
    match_count: z.number().int().positive(),
    match_threshold: z.number().finite(),
    retrieval_mode: z.enum(['vector', 'hybrid']),
    query_transform: queryTransformSchema,
    rerank_provider: z.enum(['none', 'llm', 'cohere']),
    rerank_model_override: z.string().nullish(),
    dataset: z.string().nullish(),
    dataset_sha256: z.string().regex(/^[0-9a-f]{64}$/).nullish(),
  }),
  cases: z.array(caseResult),
  aggregate,
});

// Earlier reports have neither a dataset digest nor per-case transform statuses.
const legacyCase = caseResult.extend({ transform_status: z.undefined() });
const beforeTransforms = currentReport.extend({
  config: currentReport.shape.config.extend({
    query_transform: z.undefined().transform(() => 'none' as const),
    dataset_sha256: z.undefined(),
  }),
  cases: z.array(legacyCase),
});

// Only pre-provider reports can lack the retrieval settings and label flags.
const beforeProviders = beforeTransforms.extend({
  config: beforeTransforms.shape.config.extend({
    provider: z.undefined().transform(() => 'openai' as const),
    retrieval_mode: currentReport.shape.config.shape.retrieval_mode.default('vector'),
    rerank_provider: currentReport.shape.config.shape.rerank_provider.default('none'),
  }),
  cases: z.array(legacyCase.extend({ has_ground_truth: z.boolean().optional() })),
});

const checkedReport = currentReport.refine(({ config, cases }) => {
  const direct = config.query_transform === 'none';
  // The Python runner can serialize an ordinary run with explicit nulls.
  if (!config.dataset_sha256) return direct && cases.every(row => row.transform_status == null);
  return cases.every(row => row.error != null || (
    row.transform_status != null && direct === (row.transform_status === 'direct')
  ));
}, { path: ['config', 'query_transform'], message: 'Inconsistent query transform metadata' });

export const runReportSchema = z.union([checkedReport, beforeTransforms, beforeProviders]);
export type ComparisonReport = z.infer<typeof runReportSchema>;
export type TransformStatus = z.infer<typeof status>;
export type CaseResult = z.infer<typeof caseResult>;
export type RetrievalMetrics = CaseResult['retrieval'];
export type GenerationMetrics = CaseResult['generation'];
export type LatencyMetrics = CaseResult['latency'];
export type AggregateMetrics = z.infer<typeof aggregate>;
export type RunReport = z.infer<typeof currentReport>;
