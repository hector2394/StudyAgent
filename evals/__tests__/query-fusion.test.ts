import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { z } from 'zod';
import { AI_CONFIG } from '../../lib/ai/config';

const read = (file: string): unknown =>
  JSON.parse(readFileSync(new URL(`../query-study/${file}`, import.meta.url), 'utf8'));
const id = z.string().regex(/^[a-f0-9]{24}$/);
const ids = (n: number) => z.array(z.number().int().min(0).max(2540))
  .length(n).refine(a => new Set(a).size === n);
const pool = z.object({ ids: ids(24), reranked: ids(8) }).strict();
const change = z.number().int().min(-1).max(1);
const confirmation = z.array(z.object({
  id,
  gold: ids(2),
  direct: pool,
  hyde: z.object({
    status: z.enum(['changed', 'unchanged', 'invalid']),
    digest: z.string().regex(/^[0-9a-f]{64}$/),
    ids: ids(24),
  }).strict(),
  fused: pool,
  delta24: change,
  delta_reranked5: change,
}).strict()).length(256).parse(read('confirmation.json'));

const list = z.object({ ids: z.array(z.number().int()).length(24) });
const development = z.array(z.object({
  id, gold: z.array(z.number().int()).length(2), none: list, hyde: list,
})).length(256).parse(read('rankings.json'));

function fusion(direct: number[], hyde: number[]) {
  const contribution = (index: number) => index < 0 ? 0 : 1 / (AI_CONFIG.rag.hybridRRFConstant + index + 1);
  const score = (i: number) => contribution(direct.indexOf(i)) + contribution(hyde.indexOf(i));
  const position = (i: number) => direct.includes(i) ? direct.indexOf(i) : direct.length;
  return [...new Set([...direct, ...hyde])].sort((a, b) =>
    score(b) - score(a) || position(a) - position(b) || a - b
  );
}

const both = (gold: number[], order: number[]) => Number(gold.every(i => order.includes(i)));

it('replays the exploratory fusion with a cap and checks the uncapped union separately', () => {
  expect(AI_CONFIG.rag.hybridRRFConstant).toBe(60);
  const changes = development.map(r => {
    const order = fusion(r.none.ids, r.hyde.ids);
    return {
      delta: both(r.gold, order.slice(0, 24)) - both(r.gold, r.none.ids),
      union: both(r.gold, order),
      size: order.length,
    };
  });
  expect(changes.filter(x => x.delta > 0)).toHaveLength(12);
  expect(changes.filter(x => x.delta < 0)).toHaveLength(1);
  expect(changes.filter(x => x.union)).toHaveLength(211);
  const sizes = changes.map(c => c.size).sort((a, b) => a - b);
  expect([sizes[0], (sizes[127] + sizes[128]) / 2, sizes[255]]).toEqual([24, 31, 46]);
});

it('confirms the fixed fusion rule on different questions at the same reranking depth', () => {
  expect(new Set([...development, ...confirmation].map(r => r.id)).size).toBe(512);
  expect(createHash('sha256').update(confirmation.map(r => r.id).join('')).digest('hex'))
    .toBe('3d0f89f8d2fbe9b4aed5c7dcbab7b571c19fcd5c1f65bcc77b60df28b4acee74');
  const results = confirmation.map(r => {
    if (r.hyde.status !== 'changed') expect(r.hyde.ids, r.id).toEqual(r.direct.ids);
    const order = fusion(r.direct.ids, r.hyde.ids);
    expect(r.fused.ids, r.id).toEqual(order.slice(0, 24));
    for (const ranking of [r.direct, r.fused]) {
      expect(ranking.reranked.every(i => ranking.ids.includes(i)), r.id).toBe(true);
    }
    const before = both(r.gold, r.direct.ids);
    const after = both(r.gold, r.fused.ids);
    const first = both(r.gold, r.direct.reranked.slice(0, 5));
    const last = both(r.gold, r.fused.reranked.slice(0, 5));
    expect(r.delta24, r.id).toBe(after - before);
    expect(r.delta_reranked5, r.id).toBe(last - first);
    return [before, after, first, last];
  });
  expect([0, 1, 2, 3].map(i => results.filter(row => row[i]).length)).toEqual([211, 216, 176, 179]);
  for (const [metric, gains, losses] of [
    ['delta24', 6, 1],
    ['delta_reranked5', 3, 0],
  ] as const) {
    expect(confirmation.filter(r => r[metric] === 1)).toHaveLength(gains);
    expect(confirmation.filter(r => r[metric] === -1)).toHaveLength(losses);
  }
});
