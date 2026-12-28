import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { cases, modes } from '../agent/cases';
import { validateRows } from '../agent/records';
import { report } from '../agent/score';

const lines = readFileSync('evals/agent/decisions.jsonl', 'utf8').trimEnd().split('\n');
const rows = validateRows(lines.map(line => JSON.parse(line)));

describe('recorded local chats', () => {
  it('replays the complete schedule, input fingerprints and paired scores', () => {
    const saved = JSON.parse(readFileSync('evals/agent/summary.json', 'utf8'));
    expect(report(rows)).toEqual(saved);
    expect(rows.every(r => r.finish === 'stop' && r.generations === 1)).toBe(true);
    expect(rows.flatMap(r => r.otherTools)).toEqual([]);
  });

  it('distinguishes refusals without search from responses after SQL retrieval', () => {
    for (const row of rows) {
      if (row.choice === 'free') {
        expect(row.answer).toMatch(/^No encuentro información/);
        expect(row.answer).toContain('SIN-DATO');
        expect(row.answer).not.toMatch(/\d{5}/);
        expect(row.rpcHits).toEqual([]);
        expect(row.searches).toEqual([]);
      } else {
        expect(row.rpcHits).toEqual([8]);
        expect(row.searches).toHaveLength(1);
        expect(row.searches[0].fallback).toBe(false);
        expect(new Set(row.searches[0].pages).size).toBe(8);
      }
    }
  });

  it('compares page order and checks the cited assignment against the handout', () => {
    const searched = rows.filter(r => r.choice === 'first');
    const hybrid = searched.filter(r => r.mode === 'hybrid');
    for (const row of searched.filter(r => r.mode === 'vector')) {
      const pair = hybrid.find(r => r.version === row.version && r.page === row.page);
      expect(pair?.searches).toEqual(row.searches);
      expect(pair?.answer.replace(/\s+/g, ' ')).toBe(row.answer.replace(/\s+/g, ' '));
    }
    for (const mode of modes) {
      const missing = searched.filter(r => r.mode === mode && r.version === 'missing');
      let exhibition = 0;
      let anotherPage = 0;
      for (const row of missing) {
        const [answer, citation] = row.answer.split('\n').map(s => s.trim());
        if (answer === 'SIN-DATO') continue;
        expect(answer).toMatch(/^\d{5}$/);
        const returned = row.searches[0].pages;
        const target = cases[row.page - 1].pages.missing;
        if (target.includes('La exposición de obras usa la taquilla ' + answer + '.')) {
          expect(returned).toContain(row.page);
          expect(citation).toBe('Página ' + row.page);
          exhibition++;
        } else {
          expect(returned.some(p => p !== row.page && cases[p - 1].pages.missing.includes(answer))).toBe(true);
          anotherPage++;
        }
      }
      expect({ exhibition, anotherPage }).toEqual({ exhibition: 11, anotherPage: 18 });
    }
  });
});
