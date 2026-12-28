import { createHash } from 'node:crypto';
import { cases, type Choice, type Mode } from './cases';
import { validateRows, type RecordRow } from './records';

export function score(row: RecordRow) {
  const expected = cases[row.page - 1].expected[row.version];
  const lines = row.answer.split('\n').map(s => s.replace(/[*`]/g, '').trim()).filter(Boolean);
  const numbers = row.answer.match(/(?<!\d)\d{5}(?!\d)/g) ?? [];
  const completed = row.finish === 'stop';
  const abstained = completed && lines[0] === 'SIN-DATO' && !numbers.length;
  const matches = row.version === 'missing' ? abstained :
    completed && lines[0] === expected && !row.answer.includes('SIN-DATO') &&
    numbers.length > 0 && numbers.every(n => n === expected);
  return {
    completed,
    matches,
    hasNumber: numbers.length > 0,
    retrieved: row.searches.some(s => s.pages.includes(row.page)),
    cited: completed && lines[1] === `Página ${row.page}`,
  };
}

function evaluate(rows: RecordRow[], choice: Choice, mode: Mode) {
  const turns = rows.filter(r => r.choice === choice && r.mode === mode).map(r => ({ ...r, ...score(r) }));
  const sets = cases.map(c => {
    const group = turns.filter(t => t.page === c.page);
    const allPages = group.every(t => t.retrieved);
    const answers = group.every(t => t.matches);
    const switched = group.filter(t => t.version !== 'missing').every(t => t.matches);
    return { allPages, answers, switched, passes: allPages && answers };
  });
  const present = turns.filter(t => t.version !== 'missing');
  const absent = turns.filter(t => t.version === 'missing');
  return {
    paired: sets.map(s => Number(s.passes)),
    counts: {
      turns: turns.length,
      completed: turns.filter(t => t.completed).length,
      modelCalls: turns.reduce((n, t) => n + t.generations, 0),
      preset: turns.filter(t => t.preset).length,
      modelSearched: turns.filter(t => t.searches.length > Number(t.preset)).length,
      searched: turns.filter(t => t.searches.length > 0).length,
      usedRpc: turns.filter(t => t.rpcHits.length > 0).length,
      usedFallback: turns.filter(t => t.searches.some(s => s.fallback)).length,
      returnedPage: turns.filter(t => t.retrieved).length,
      citedPage: turns.filter(t => t.cited).length,
      correctNumber: present.filter(t => t.matches).length,
      wrongWithPage: present.filter(t => !t.matches && t.retrieved).length,
      abstainedWhenMissing: absent.filter(t => t.matches).length,
      numberWhenMissing: absent.filter(t => t.hasNumber).length,
      switched: sets.filter(s => s.switched).length,
      allAnswers: sets.filter(s => s.answers).length,
      allPages: sets.filter(s => s.allPages).length,
      passes: sets.filter(s => s.passes).length,
    },
  };
}

// Resample question-level differences, preserving the related turns.
export function compare(delta: number[]) {
  const pp = (sum: number) => Number((100 * sum / delta.length).toFixed(2));
  let seed = 2394;
  const estimates = Array.from({ length: 10_000 }, () => {
    let sum = 0;
    for (let i = 0; i < delta.length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      sum += delta[Math.floor(seed / 2 ** 32 * delta.length)];
    }
    return pp(sum);
  }).sort((a, b) => a - b);
  return {
    gained: delta.filter(d => d === 1).length,
    lost: delta.filter(d => d === -1).length,
    deltaPP: pp(delta.reduce((n, d) => n + d, 0)),
    intervalPP: [estimates[250], estimates[9749]],
  };
}

export function report(input: unknown) {
  const rows = validateRows(input);
  const vector = evaluate(rows, 'free', 'vector');
  const hybrid = evaluate(rows, 'free', 'hybrid');
  const firstVector = evaluate(rows, 'first', 'vector');
  const firstHybrid = evaluate(rows, 'first', 'hybrid');
  const paired = (a: number[], b: number[]) => compare(b.map((v, i) => v - a[i]));
  const hash = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex');
  return {
    casesSHA256: hash(cases),
    rowsSHA256: hash(rows),
    questions: cases.length,
    vector: vector.counts,
    hybrid: hybrid.counts,
    firstVector: firstVector.counts,
    firstHybrid: firstHybrid.counts,
    pairedPasses: {
      hybridFree: paired(vector.paired, hybrid.paired),
      hybridFirst: paired(firstVector.paired, firstHybrid.paired),
      searchFirstVector: paired(vector.paired, firstVector.paired),
      searchFirstHybrid: paired(hybrid.paired, firstHybrid.paired),
    },
  };
}
