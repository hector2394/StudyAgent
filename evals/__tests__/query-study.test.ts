import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AI_CONFIG } from '../../lib/ai/config';
import { buildQueryTransformPrompt } from '../../lib/ai/prompts';

const modes = ['rewrite', 'hyde'] as const;
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const ids = (size: number) => z.array(z.number().int().min(0).max(2543))
  .length(size).refine(list => new Set(list).size === size);
const ranked = z.object({
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  above: z.number().int().min(0).max(8),
  ids: ids(24),
  reranked: ids(8),
}).strict();
const delta = z.number().int().min(-1).max(1);
const variant = ranked.extend({
  status: z.enum(['changed', 'unchanged', 'invalid']),
  delta5: delta,
  delta24: delta,
  delta_reranked5: delta,
});
const row = z.object({
  id: z.string().regex(/^[a-f0-9]{24}$/),
  gold: ids(2),
  none: ranked.extend({ status: z.literal('direct') }),
  rewrite: variant,
  hyde: variant,
}).strict();

const file = new URL('../query-study/rankings.json', import.meta.url);
const rows = z.array(row).length(256).parse(JSON.parse(readFileSync(file, 'utf8')));
const both = (gold: number[], pool: number[], k: number) =>
  Number(gold.every(id => pool.slice(0, k).includes(id)));

describe('HotpotQA query inputs', () => {
  it('uses the pinned question IDs, labels, direct candidates, cutoff counts and reranked order', () => {
    expect(new Set(rows.map(r => r.id)).size).toBe(256);
    // Projection of the reference in f43ab368, in the same order as the benchmark.
    const direct = rows.map(r => [r.id, r.gold, r.none.ids, r.none.above, r.none.reranked]);
    expect(digest(direct)).toBe('ce23faf80abdb3e8b81e5a023117a276a3dae278fc739f6622b02db05bf9dade');
    const template = modes.map(mode => buildQueryTransformPrompt('Probe?', mode));
    expect(digest([AI_CONFIG.evaluation.transformMaxTokens, ...template]))
      .toBe('c0b080fb63d29b961864c9cb964c7afd15567c314783bb0cef8d7fd3c415bb4d');
  });

  it('checks every fallback, candidate pool and paired change', () => {
    expect(rows.filter(r => r.rewrite.status === 'unchanged')).toHaveLength(138);
    expect(rows.filter(r => r.rewrite.status === 'changed')).toHaveLength(118);
    expect(rows.filter(r => r.hyde.status === 'changed')).toHaveLength(255);
    expect(rows.filter(r => r.hyde.status === 'invalid')).toHaveLength(1);
    for (const r of rows) {
      for (const mode of modes) {
        const input = r[mode];
        expect(input.reranked.every(id => input.ids.includes(id)), r.id).toBe(true);
        expect(input.digest === r.none.digest, r.id).toBe(input.status !== 'changed');
        if (input.status !== 'changed') {
          expect(input.ids, r.id).toEqual(r.none.ids);
          expect(input.above, r.id).toBe(r.none.above);
          expect(input.reranked, r.id).toEqual(r.none.reranked);
        }
        expect(input.delta24, r.id).toBe(both(r.gold, input.ids, 24) - both(r.gold, r.none.ids, 24));
        expect(input.delta5, r.id).toBe(both(r.gold, input.ids, 5) - both(r.gold, r.none.ids, 5));
        expect(input.delta_reranked5, r.id).toBe(
          both(r.gold, input.reranked, 5) - both(r.gold, r.none.reranked, 5)
        );
      }
    }
  });

  it('replays the reported totals and the direction of every transition', () => {
    const totals = (['none', ...modes] as const).map(mode => {
      const pairs = rows.map(r => {
        const p = r[mode];
        return [
          both(r.gold, p.ids, 24),
          both(r.gold, p.ids, 5),
          both(r.gold, p.ids, Math.min(5, p.above)),
          both(r.gold, p.reranked, 5),
        ];
      });
      return [0, 1, 2, 3].map(i => pairs.filter(scores => scores[i]).length);
    });
    expect(totals).toEqual([
      [197, 121, 62, 160],
      [198, 121, 58, 162],
      [195, 118, 59, 157],
    ]);
    const transitions = modes.map(mode =>
      (['delta24', 'delta5', 'delta_reranked5'] as const).map(metric =>
        [1, -1].map(value => rows.filter(r => r[mode][metric] === value).length)
      )
    );
    expect(transitions).toEqual([
      [[2, 1], [2, 2], [3, 1]],
      [[13, 15], [18, 21], [11, 14]],
    ]);
  });
});
