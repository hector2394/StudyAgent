import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { z } from 'zod';
import { digest } from '../answers/score';

const hash = z.string().regex(/^[0-9a-f]{64}$/);
const ids = (count: number) => z.array(z.number().int().min(0).max(2543))
  .length(count).refine(a => new Set(a).size === a.length);
const result = z.object({
  input: hash,
  status: z.enum(['answer', 'abstain', 'invalid', 'length']),
  answer: hash.nullable(),
  cited: z.array(z.number().int().min(1).max(5)).max(5).refine(a => new Set(a).size === a.length),
  textual: z.object({
    answer: hash,
    cited: z.array(z.string().regex(/^(?:Fuente )?[1-5]$/)).min(1).max(5)
      .refine(a => new Set(a.map(s => s.slice(-1))).size === a.length),
  }).strict().optional(),
}).strict().refine(r => r.status === 'answer' ? r.answer !== null : r.answer === null && !r.cited.length)
  .refine(r => !r.textual || r.status === 'invalid');
const ranking = z.object({ ids: ids(5), plain: result, constrained: result }).strict()
  .refine(r => !r.constrained.textual && r.plain.input !== r.constrained.input);
const schema = z.array(z.object({
  id: z.string().regex(/^[0-9a-f]{24}$/),
  gold: ids(2),
  target: hash,
  unfiltered: ranking,
  reranked: ranking,
}).strict()).length(256);
const data = new URL('../answers/comparison.json', import.meta.url);
const rows = schema.parse(JSON.parse(readFileSync(data, 'utf8')));

it('checks all questions, labels, normalized reference answers and retrieved lists against the frozen sample', () => {
  const keys = rows.map(r => [r.id, r.gold, r.unfiltered.ids, r.reranked.ids, r.target]);
  expect(digest(JSON.stringify(keys))).toBe('486e64261b856dc59e7ae535381906e876d342473df3ca83a9774db9b5cff48d');
  for (const { id, unfiltered, reranked } of rows) {
    const sameOrder = unfiltered.ids.every((v, i) => v === reranked.ids[i]);
    for (const mode of ['plain', 'constrained'] as const) {
      expect(unfiltered[mode].input === reranked[mode].input, id).toBe(sameOrder);
    }
  }
});

it.each([
  ['plain', '53c947fadeb56aae306750494a95446c757b02052e87b7807d419c9b88f4e17f'],
  ['constrained', 'b83a2ebbc0d1d0adac593bde015ae8eb7c1a4a9ab5fa16a9119b2c1ffc6dd740'],
] as const)('preserves the original strict scores for the %s run', (run, expected) => {
  const original = (list: z.infer<typeof ranking>) => {
    const { input, status, answer, cited } = list[run];
    return { ids: list.ids, input, status, answer, cited };
  };
  const lines = rows.map((r, i) => {
    const unfiltered = original(r.unfiltered);
    const reranked = original(r.reranked);
    const order = i % 2 === 0 ? { unfiltered, reranked } : { reranked, unfiltered };
    return JSON.stringify({ id: r.id, gold: r.gold, ...order, target: r.target });
  });
  expect(digest('[\n' + lines.join(',\n') + '\n]\n')).toBe(expected);
});

function score(target: string, gold: number[], ids: number[], answer: string | null, positions: number[]) {
  const available = gold.every(i => ids.includes(i));
  const sources = positions.map(n => ids[n - 1]);
  const cited = sources.length === gold.length && gold.every(i => sources.includes(i));
  const exact = answer === target;
  return { joint: exact && cited, exact, cited, available };
}

it('requires both cited titles and no extras, even with an exact answer', () => {
  const measure = (cited: number[], answer = 'blue') => score('blue', [4, 17], [17, 91, 4, 23, 8], answer, cited);
  expect(measure([1, 3]).joint).toBe(true);
  for (const citations of [[1], [1, 2], [1, 3, 5], []]) {
    expect(measure(citations)).toMatchObject({ exact: true, available: true, cited: false, joint: false });
  }
  expect(measure([3, 1], 'green')).toMatchObject({ exact: false, cited: true, joint: false });
});

it.each([
  // Protocol, joint matches before/after, gains/losses, exact answers, exact title sets and invalid outputs.
  ['strict', [10, 9], [5, 6], [17, 21], [13, 12], [130, 137]],
  ['text allowed', [37, 39], [18, 16], [80, 89], [51, 58], [0, 0]],
  ['constrained', [36, 37], [18, 17], [80, 89], [54, 60], [0, 0]],
] as const)('checks the paired comparison for %s', (protocol, joint, changes, exact, cited, invalid) => {
  const pairs = rows.map(row => (['unfiltered', 'reranked'] as const).map(method => {
    const record = row[method];
    const raw = protocol === 'constrained' ? record.constrained : record.plain;
    const alternate = protocol === 'text allowed' && raw.textual;
    const positions = alternate ? alternate.cited.map(s => Number(s.slice(-1))) : raw.cited;
    return {
      ...score(row.target, row.gold, record.ids, alternate ? alternate.answer : raw.answer, positions),
      invalid: !alternate && (raw.status === 'invalid' || raw.status === 'length'),
    };
  }));
  const counts = (metric: keyof typeof pairs[number][number]) =>
    [0, 1].map(i => pairs.filter(p => p[i][metric]).length);
  expect(counts('available')).toEqual([121, 160]);
  expect(counts('joint')).toEqual(joint);
  expect(counts('exact')).toEqual(exact);
  expect(counts('cited')).toEqual(cited);
  expect(counts('invalid')).toEqual(invalid);
  expect(pairs.filter(([a, b]) => !a.joint && b.joint)).toHaveLength(changes[0]);
  expect(pairs.filter(([a, b]) => a.joint && !b.joint)).toHaveLength(changes[1]);
});
