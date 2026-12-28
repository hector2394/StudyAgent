import { describe, expect, it } from 'vitest';
import { compareTransforms } from '../transform-comparison';
import { runReportSchema, type ComparisonReport } from '../types';

function report(mode: 'none' | 'rewrite' | 'hyde'): ComparisonReport {
  const cases = ['first', 'second'].map((id, i) => ({
    case_id: id,
    question: `Question ${i}?`,
    transform_status: mode === 'none' ? 'direct' : 'changed',
    has_ground_truth: true,
    retrieval: {
      recall_at_5: 1, recall_at_8: 1, mrr: 1, hit_rate_at_5: 1, hit_rate_at_8: 1,
      retrieved_chunk_ids: [id],
    },
    generation: { faithfulness: 1, answer_relevancy: 1, answer_text: 'private' },
    latency: { retrieval_ms: 10, generation_ms: 10, judge_ms: 10, total_ms: 30 },
    error: null,
  }));
  return runReportSchema.parse({
    timestamp: '2026-01-01T00:00:00.000Z',
    config: {
      provider: 'openai', chat_model: 'chat', embedding_model: 'encoder',
      embedding_dimensions: 1536, match_count: 8, match_threshold: 0.5,
      retrieval_mode: 'vector', query_transform: mode, rerank_provider: 'none',
      dataset_sha256: 'a'.repeat(64),
    },
    aggregate: {
      n_cases: 2, n_with_ground_truth: 2,
      retrieval: {
        avg_recall_at_5: 1, avg_recall_at_8: 1, avg_mrr: 1,
        avg_hit_rate_at_5: 1, avg_hit_rate_at_8: 1,
      },
      generation: { avg_faithfulness: 1, avg_answer_relevancy: 1 },
      latency: { avg_total_ms: 30, p95_total_ms: 30 },
    },
    cases,
  });
}

describe('transform comparisons', () => {
  it('pairs by ID and keeps unchanged cases and provider fallbacks in the comparison', () => {
    const baseline = report('none');
    const candidate = report('rewrite');
    baseline.cases[0].retrieval.mrr = 0.5;
    candidate.cases[0].retrieval.recall_at_5 = 0.5;
    candidate.cases[1].transform_status = 'error';
    candidate.cases.reverse();
    const rows = compareTransforms(baseline, candidate);
    expect(rows).toEqual([
      { case_id: 'second', baseline_status: 'direct', candidate_status: 'error',
        recall_at_5_delta: 0, mrr_delta: 0, faithfulness_delta: 0 },
      { case_id: 'first', baseline_status: 'direct', candidate_status: 'changed',
        recall_at_5_delta: -0.5, mrr_delta: 0.5, faithfulness_delta: 0 },
    ]);
  });

  it('distinguishes unlabelled retrieval from zero change', () => {
    const pair = [report('rewrite'), report('hyde')] as const;
    for (const run of pair) {
      run.cases[0].has_ground_truth = false;
      run.aggregate.n_with_ground_truth = 1;
    }
    expect(compareTransforms(...pair)?.[0]).toMatchObject({
      recall_at_5_delta: null, mrr_delta: null, faithfulness_delta: 0,
    });
  });

  it('keeps older retrieval comparisons readable and rejects unpaired transform runs', () => {
    const original = report('none');
    const old = runReportSchema.parse({
      ...original,
      config: { ...original.config, query_transform: undefined, dataset_sha256: undefined, provider: undefined },
      cases: original.cases.map(row => ({ ...row, transform_status: undefined })),
    });
    expect(old.config).toMatchObject({ provider: 'openai', query_transform: 'none' });
    expect(compareTransforms(old, original)).toBeNull();
    expect(() => compareTransforms(old, report('hyde'))).toThrow(/same dataset/);
  });

  it.each([
    ['083d2cc', undefined, undefined],
    ['7a6be5f', 'hybrid', undefined],
    ['6e9f53d', 'vector', 'llm'],
  ] as const)('compares pre-provider reports from %s without inventing label flags', (_, mode, rerank) => {
    const current = report('none');
    const old = runReportSchema.parse({
      ...current,
      config: {
        ...current.config, provider: undefined, retrieval_mode: mode, rerank_provider: rerank,
        query_transform: undefined, dataset_sha256: undefined,
      },
      cases: current.cases.map(row => ({ ...row, transform_status: undefined, has_ground_truth: undefined })),
    });
    expect(old.config).toMatchObject({
      provider: 'openai', retrieval_mode: mode ?? 'vector', rerank_provider: rerank ?? 'none',
    });
    expect(old.cases[0].has_ground_truth).toBeUndefined();
    expect(compareTransforms(old, current)).toBeNull();
    expect(() => compareTransforms(old, report('hyde'))).toThrow(/same dataset/);
  });

  it.each(['none', 'rewrite', 'hyde'] as const)('requires labels and retrieval settings for %s', mode => {
    const current = report(mode);
    const cases = current.cases.map(row => ({ ...row, has_ground_truth: undefined }));
    expect(runReportSchema.safeParse({ ...current, cases }).success).toBe(false);
    for (const key of ['retrieval_mode', 'rerank_provider']) {
      const config = { ...current.config, [key]: undefined };
      expect(runReportSchema.safeParse({ ...current, config }).success).toBe(false);
    }
  });

  it('keeps the provider from reports written before query transforms existed', () => {
    const original = report('none');
    const old = runReportSchema.parse({
      ...original,
      config: { ...original.config, provider: 'google', query_transform: undefined, dataset_sha256: undefined },
      cases: original.cases.map(row => ({ ...row, transform_status: undefined })),
    });
    expect(old.config).toMatchObject({ provider: 'google', query_transform: 'none' });
    expect(compareTransforms(old, original)).toBeNull();
  });

  it.each(['none', 'rewrite', 'hyde'] as const)('does not silently default a missing field in %s', mode => {
    const original = report(mode);
    const config = { ...original.config, query_transform: undefined };
    const cases = original.cases.map(row => ({ ...row, transform_status: undefined }));
    expect(runReportSchema.safeParse({ ...original, config }).success).toBe(false);
    expect(runReportSchema.safeParse({ ...original, config, cases }).success).toBe(false);
    expect(runReportSchema.safeParse({
      ...original, config: { ...config, dataset_sha256: undefined },
    }).success).toBe(false);
    expect(runReportSchema.safeParse({
      ...original, config: { ...original.config, provider: undefined },
    }).success).toBe(false);
  });

  it('rejects a changed case marked as a direct run even when both headers agree', () => {
    const candidate = report('hyde');
    candidate.config.query_transform = 'none';
    expect(runReportSchema.safeParse(candidate).success).toBe(false);
  });

  it('reads nullable Python fields without treating missing metadata as a matched pair', () => {
    const original = report('none');
    const fromPython = runReportSchema.parse({
      ...original,
      config: { ...original.config, dataset_sha256: null, rerank_model_override: null },
      cases: original.cases.map(row => ({ ...row, transform_status: null })),
    });
    expect(compareTransforms(fromPython, original)).toBeNull();
    expect(() => compareTransforms(fromPython, report('rewrite'))).toThrow(/same dataset/);
  });

  const corruptions: Record<string, (run: ComparisonReport) => void> = {
    digest: run => { run.config.dataset_sha256 = 'b'.repeat(64); },
    threshold: run => { run.config.match_threshold = 0; },
    reranker: run => { run.config.rerank_model_override = 'another'; },
    missing: run => { run.cases.pop(); },
    duplicate: run => { run.cases[0].case_id = 'second'; },
    question: run => { run.cases[0].question = 'Different?'; },
    labels: run => { run.cases[0].has_ground_truth = false; },
    status: run => { run.cases[0].transform_status = 'direct'; },
    failed: run => { run.cases[0].error = 'failure'; },
  };
  it.each(Object.keys(corruptions))('rejects a mismatch in %s', key => {
    const candidate = report('hyde');
    corruptions[key](candidate);
    expect(() => compareTransforms(report('none'), candidate)).toThrow();
  });

  it('rejects an invalid transform mode or score instead of silently using defaults', () => {
    const run = report('none');
    run.cases[0].retrieval.mrr = 2;
    expect(runReportSchema.safeParse(run).success).toBe(false);
    run.cases[0].retrieval.mrr = 0;
    expect(runReportSchema.safeParse({ ...run, config: { ...run.config, query_transform: 'unknown' } }).success)
      .toBe(false);
  });
});
