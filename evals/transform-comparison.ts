import type { ComparisonReport } from './types';

const settings = [
  'provider', 'chat_model', 'embedding_model', 'embedding_dimensions',
  'match_count', 'match_threshold', 'retrieval_mode', 'rerank_provider', 'rerank_model_override',
] as const;

function validateCases(report: ComparisonReport) {
  const { config, aggregate, cases } = report;
  if (!cases.length || cases.length !== aggregate.n_cases
      || cases.filter(row => row.has_ground_truth).length !== aggregate.n_with_ground_truth) {
    throw new Error('Incomplete evaluation. Check the case and label counts.');
  }
  const byId = new Map(cases.map(row => [row.case_id, row]));
  if (byId.size !== cases.length) throw new Error('Duplicate case ID.');
  for (const row of cases) {
    if (row.error != null) throw new Error('A pipeline failed. Rerun both reports with complete cases.');
    if (!row.transform_status || (config.query_transform === 'none') !== (row.transform_status === 'direct')) {
      throw new Error('Missing or inconsistent transform status.');
    }
  }
  return byId;
}

// Only the transform may vary. Legacy vector vs. hybrid comparisons have no such constraint.
export function compareTransforms(baseline: ComparisonReport, candidate: ComparisonReport) {
  const a = baseline.config;
  const b = candidate.config;
  if (a.query_transform === b.query_transform) return null;
  if (!a.dataset_sha256 || a.dataset_sha256 !== b.dataset_sha256) {
    throw new Error('Rerun both modes on the same dataset to compare transforms.');
  }
  for (const key of settings) {
    if (a[key] !== b[key]) throw new Error(`Incompatible setting for a paired comparison: ${key}`);
  }
  const before = validateCases(baseline);
  const after = validateCases(candidate);
  if (before.size !== after.size) throw new Error('Case counts differ.');
  return candidate.cases.map(row => {
    const base = before.get(row.case_id);
    if (!base || base.question !== row.question || base.has_ground_truth !== row.has_ground_truth) {
      throw new Error('Case IDs, questions or labels differ.');
    }
    return {
      case_id: row.case_id,
      baseline_status: base.transform_status,
      candidate_status: row.transform_status,
      recall_at_5_delta: row.has_ground_truth ? row.retrieval.recall_at_5 - base.retrieval.recall_at_5 : null,
      mrr_delta: row.has_ground_truth ? row.retrieval.mrr - base.retrieval.mrr : null,
      faithfulness_delta: row.generation.faithfulness - base.generation.faithfulness,
    };
  });
}
