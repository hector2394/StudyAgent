import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AI_CONFIG } from '../../lib/ai/config';
import { average, hitRateAtK, meanReciprocalRank, recallAtK } from '../metrics';
import summary from '../public/summary.json';

const { matchCount, rerankCandidatePoolMultiplier } = AI_CONFIG.rag;
const paragraph = z.number().int().min(0).lt(summary.paragraphs).transform(String);
const ranking = z.object({
  id: z.string().regex(/^[a-f0-9]{24}$/),
  kind: z.enum(['bridge', 'comparison']),
  gold: z.array(paragraph).length(2),
  vector: z.array(paragraph).max(matchCount),
  unfiltered: z.array(paragraph).length(matchCount * rerankCandidatePoolMultiplier),
  hybrid: z.array(paragraph).length(matchCount),
  reranked: z.array(paragraph).length(matchCount),
}).strict();

const rows = readFileSync(new URL('../public/rankings.jsonl', import.meta.url), 'utf8')
  .trim().split(/\r?\n/).map(line => ranking.parse(JSON.parse(line)));

describe('public HotpotQA rankings', () => {
  it('uses the same questions and candidate pool throughout', () => {
    expect(rows).toHaveLength(summary.questions);
    expect(new Set(rows.map(r => r.id)).size).toBe(rows.length);
    for (const row of rows) {
      expect(row.vector).toEqual(row.unfiltered.slice(0, row.vector.length));
      expect(row.unfiltered).toEqual(expect.arrayContaining(row.reranked));
      for (const ids of [row.gold, row.vector, row.unfiltered, row.hybrid, row.reranked]) {
        expect(new Set(ids).size).toBe(ids.length);
      }
    }
  });

  it.each(['vector', 'unfiltered', 'hybrid', 'reranked'] as const)(
    'reproduces Python retrieval scores for %s',
    (method) => {
      const expected = summary.scores[method];
      const recalls = rows.map(r => recallAtK(r[method], r.gold, 5));
      const hits = rows.map(r => hitRateAtK(r[method], r.gold, 5));
      const reciprocalRanks = rows.map(r => meanReciprocalRank(r[method].slice(0, matchCount), r.gold));
      expect(hits.filter(Boolean)).toHaveLength(expected.hits_at_5);
      expect(recalls.filter(value => value === 1)).toHaveLength(expected.both_at_5);
      expect(average(recalls)).toBeCloseTo(expected.recall_at_5, 12);
      expect(average(reciprocalRanks)).toBeCloseTo(expected.mrr_at_8, 12);
    }
  );
});
