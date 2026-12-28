import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { z } from 'zod';
import { buildSummaryNotesPrompt, buildSummaryPrompt } from '../../lib/ai/prompts';
import { planSummary } from '../../lib/ai/summary';
import { reports } from '../summaries/fixtures';

const sample = z.object({
  name: z.string(),
  mode: z.enum(['direct', 'hierarchical']),
  summary: z.string().min(1).nullable(),
  elapsedMs: z.number().int().positive(),
  calls: z.array(z.object({
    digest: z.string().regex(/^[0-9a-f]{64}$/),
    stop: z.enum(['stop', 'length']),
    input: z.number().int().positive(),
    output: z.number().int().nonnegative(),
  }).strict()).max(7),
}).strict();

type Facts = ReturnType<typeof reports>[number]['facts'];
const hash = (prompt: string) => createHash('sha256').update(prompt).digest('hex');

function score(text: string, facts: Facts) {
  const ids = new Set(text.match(/\b[A-Z]{2}-\d{2}\b/g));
  const unknown = [...ids].filter(id => !facts.some(f => f.id === id));
  const sentences = text.split(/[.!?;\n]+/);
  const pairs = facts.filter(({ id, minutes }) => sentences.some(sentence =>
    new RegExp(`\\b${id}\\b`).test(sentence) &&
    new RegExp(`\\b${minutes}\\s+minutos\\b`).test(sentence)
  ));
  return [pairs.length, ids.size - unknown.length, unknown.length];
}

it('counts distinct matches and separates an adjacent duration from the same sentence', () => {
  const facts = reports(false)[0].facts;
  expect(score('TE-11, 37 minutos. TE-11, 37 minutos. TE-12. Después, 22 minutos. OL-23.', facts))
    .toEqual([1, 2, 1]);
  expect(score('TE-110 duró 37 minutos. TE-11 duró 137 minutos.', facts)).toEqual([0, 1, 0]);
});

// A list with every ID and every duration can still assign all of them incorrectly.
function associations(text: string, facts: Facts) {
  const values = new Map<string, Set<number>>();
  for (const sentence of text.split(/[.!?;\n]+/)) {
    for (const section of [sentence, ...(sentence.match(/\([^()]*\)/g) ?? [])]) {
      const codes = new Set(section.match(/\b[A-Z]{2}-\d{2}\b/g));
      const durations = new Set([...section.matchAll(/\b(\d+)\s+min(?:utos)?\b/g)].map(m => Number(m[1])));
      if (codes.size !== 1 || durations.size !== 1) continue;
      const [id] = codes;
      const [duration] = durations;
      const found = values.get(id) ?? new Set<number>();
      found.add(duration);
      values.set(id, found);
    }
  }
  return facts.filter(({ id, minutes }) => {
    const found = values.get(id);
    return found?.size === 1 && found.has(minutes);
  }).length;
}

it('accepts both orders and rejects swapped, contradictory and ambiguous values', () => {
  const facts = reports(false)[0].facts;
  expect(associations('Sala (TE-11, 37 min) y patio (22 minutos, TE-12).', facts)).toBe(2);
  expect(associations('Sala (TE-11, 22 min) y patio (37 minutos, TE-12).', facts)).toBe(0);
  expect(associations('TE-11 duró 37 min. TE-11 duró 22 min.', facts)).toBe(0);
  expect(associations('TE-11 y TE-12 duraron 37 y 22 minutos.', facts)).toBe(0);
  expect(associations('TE-11, 37 min. TE-11, 37 min.', facts)).toBe(1);
});

it('changes every correct association without changing the set of numbers', () => {
  const original = reports(false);
  for (const [i, doc] of reports(true).entries()) {
    const a = original[i].facts;
    const b = doc.facts;
    expect(b.map(f => f.id)).toEqual(a.map(f => f.id));
    expect(b.map(f => f.minutes).sort()).toEqual(a.map(f => f.minutes).sort());
    expect(b.every((fact, j) => fact.minutes !== a[j].minutes)).toBe(true);
    const list = a.map(f => f.id + ', ' + f.minutes + ' min').join('. ');
    expect(associations(list, a)).toBe(8);
    expect(associations(list, b)).toBe(0);
  }
});

it.each([
  // Per document and mode: literal pairs, known IDs, foreign IDs, unambiguous pairs and opposite-key matches.
  ['results.json', false, Array.from({ length: 3 }, () => [[0, 2, 0, 0, 0], [1, 8, 0, 8, 0]])],
  ['rotated.json', true, [
    [[0, 2, 0, 0, 0], [1, 8, 0, 8, 0]],
    [[0, 2, 0, 0, 0], [0, 0, 0, 0, 0]],
    [[0, 2, 0, 0, 0], [8, 8, 0, 8, 0]],
  ]],
] as const)('checks original prompt hashes and rescoring for %s', (file, rotate, expected) => {
  const path = new URL('../summaries/' + file, import.meta.url);
  const results = z.array(sample).length(6).parse(JSON.parse(readFileSync(path, 'utf8')));
  const corpus = reports(rotate);
  const rows = corpus.map((report, index) => {
    expect(report.chunks).toHaveLength(8);
    return (['direct', 'hierarchical'] as const).map(mode => {
      const matches = results.filter(r => r.name === report.name && r.mode === mode);
      expect(matches).toHaveLength(1);
      const { calls, summary } = matches[0];
      const parts = planSummary(report.chunks, mode === 'hierarchical');
      if (!parts) throw new Error('Unsupported input');
      const prompts = mode === 'direct'
        ? [buildSummaryPrompt(parts[0], 'long')]
        : parts.map(buildSummaryNotesPrompt);
      expect(calls.slice(0, prompts.length).map(c => c.digest)).toEqual(prompts.map(hash));
      const missing = rotate && index === 1 && mode === 'hierarchical';
      expect(calls).toHaveLength(mode === 'direct' ? 1 : missing ? 2 : 3);
      expect(calls.every(c => c.stop === 'stop')).toBe(true);
      expect(summary === null).toBe(missing);
      const text = summary ?? '';
      return [
        ...score(text, report.facts),
        associations(text, report.facts),
        associations(text, reports(!rotate)[index].facts),
      ];
    });
  });
  expect(rows).toEqual(expected);
  const usage = (['direct', 'hierarchical'] as const).map(mode => {
    const runs = results.filter(r => r.mode === mode);
    const calls = runs.flatMap(r => r.calls);
    return [
      calls.reduce((sum, c) => sum + c.input, 0),
      calls.reduce((sum, c) => sum + c.output, 0),
      runs.map(r => r.elapsedMs).sort((a, b) => a - b)[1],
    ];
  });
  expect(usage).toEqual(rotate
    ? [[13100, 1694, 199658], [14348, 3299, 218060]]
    : [[13100, 1797, 177535], [14866, 3671, 180555]]);
});
