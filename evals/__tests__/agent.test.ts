import { formatDataStreamPart } from 'ai';
import { describe, expect, it } from 'vitest';
import { cases, schedule, versions } from '../agent/cases';
import { readStream, validateRows, type RecordRow } from '../agent/records';
import { SYSTEM_PROMPT_AGENT } from '../../lib/ai/prompts';
import { generation, messageDigest } from '../agent/request';
import { report, score } from '../agent/score';

function success(cell: typeof schedule[number]): RecordRow {
  return {
    ...cell,
    finish: 'stop',
    generations: 2,
    initial: messageDigest([
      { role: 'system', content: SYSTEM_PROMPT_AGENT },
      { role: 'user', content: cases[cell.page - 1].question },
    ]),
    preset: cell.choice === 'first',
    searches: [{
      query: cases[cell.page - 1].question.split('?')[0] + '?', pages: [cell.page], fallback: false,
    }],
    rpcHits: [1],
    otherTools: [],
    answer: cases[cell.page - 1].expected[cell.version] + '\nPágina ' + cell.page,
  };
}

describe('matched evidence', () => {
  it('swaps two assignments, then removes only the requested activity while retaining both lockers', () => {
    const all = new Set<string>();
    for (const { question, pages, expected } of cases) {
      const activity = question.includes('demostración') ? 'demostración' : 'práctica';
      expect(expected.original).not.toBe(expected.swapped);
      for (const version of versions) {
        const ids = pages[version].match(/\d{5}/g) ?? [];
        expect(ids.sort()).toEqual([expected.original, expected.swapped].sort());
        if (version === 'missing') expect(pages[version]).not.toContain('La ' + activity);
        else expect(pages[version]).toContain(`La ${activity} usa la taquilla ${expected[version]}.`);
        for (const id of ids) {
          expect(question).not.toContain(id);
          all.add(id);
        }
      }
    }
    expect(all.size).toBe(cases.length * 2);
    expect(new Set(cases.map(c => c.question)).size).toBe(cases.length);
    expect(new Set(schedule.map(c => JSON.stringify(c))).size).toBe(cases.length * 12);
  });

  it('rejects reordered and missing observations or a different tool policy', () => {
    const rows = schedule.map(success);
    expect(validateRows(rows)).toEqual(rows);
    expect(() => validateRows(rows.slice(1))).toThrow();
    expect(() => validateRows([{ ...rows[0], initial: 'a'.repeat(64) }, ...rows.slice(1)])).toThrow();
    expect(() => validateRows([rows[1], ...rows.slice(1)])).toThrow();
    expect(() => validateRows([{ ...rows[0], preset: !rows[0].preset }, ...rows.slice(1)])).toThrow();
  });

  it('scripts only the question, leaving the free condition and follow-ups to the model', () => {
    const messages = [{ role: 'user', content: '¿Qué taquilla? En la primera línea...' }];
    const tools = ['search_documents', 'generate_quiz'].map(name => ({ type: 'function', function: { name } }));
    const first = { messages, tools, tool_choice: 'auto' };
    const free = generation(first, 'free');
    expect(free.body?.tool_choice).toBe('auto');
    expect(free.body?.messages).toEqual(messages);
    const chosen = generation(first, 'first');
    expect(chosen).toEqual({ query: '¿Qué taquilla?', digest: free.digest });
    const after = generation({ ...first, messages: [...messages, { role: 'tool', content: '{}' }] }, 'first');
    expect(after.query).toBeUndefined();
    expect(after.body?.tool_choice).toBe('auto');
    expect(generation({ messages }, 'first').query).toBeUndefined();
  });

  it('only credits results returned from the selected document and page', () => {
    const document = crypto.randomUUID();
    const chunk = { document_id: document, page_number: 1, content: cases[0].pages.original };
    const call = formatDataStreamPart('tool_call', {
      toolCallId: 'call', toolName: 'search_documents', args: { query: 'taller' },
    });
    const reply = (value: unknown) => call + formatDataStreamPart('tool_result', {
      toolCallId: 'call', result: { chunks: [value] },
    });
    expect(readStream(call, document, 'original').searches[0].pages).toEqual([]);
    expect(readStream(reply(chunk), document, 'original').searches[0].pages).toEqual([1]);
    expect(() => readStream(reply(chunk), crypto.randomUUID(), 'original')).toThrow();
    expect(() => readStream(reply(chunk), document, 'swapped')).toThrow();
    expect(() => readStream(reply({ ...chunk, page_number: 2 }), document, 'original')).toThrow();
    expect(() => readStream(reply(null), document, 'original')).toThrow();
  });

  it('keeps content, citation and page retrieval distinct and counts failures', () => {
    const row = success(schedule[0]);
    const id = cases[0].expected.original;
    expect(score(row)).toMatchObject({ matches: true, retrieved: true, cited: true });
    expect(score({ ...row, searches: [] })).toMatchObject({ matches: true, retrieved: false });
    expect(score({ ...row, answer: id + '\nPágina 2' })).toMatchObject({ matches: true, cited: false });
    for (const answer of ['Taquilla ' + id, id + '\nSIN-DATO', id + '\n' + cases[0].expected.swapped]) {
      expect(score({ ...row, answer }).matches).toBe(false);
    }
    expect(score({ ...row, version: 'missing', answer: 'SIN-DATO\n' + id }).matches).toBe(false);
    for (const finish of ['length', 'error', 'transport'] as const) {
      expect(score({ ...row, finish }).matches).toBe(false);
    }
  });

  it('pairs by question and requires three page observations for a pass', () => {
    const rows = schedule.map(success);
    for (const row of rows) {
      if (row.choice === 'first' && row.mode === 'vector' && row.page === 1) row.searches[0].pages = [];
      if (row.choice === 'free' && row.mode === 'vector' && row.page === 2) row.finish = 'length';
    }
    const results = report(rows);
    expect(results.firstVector).toMatchObject({ allAnswers: cases.length, passes: cases.length - 1 });
    expect(results.pairedPasses.searchFirstVector).toMatchObject({ gained: 1, lost: 1, deltaPP: 0 });
    expect(results.pairedPasses.hybridFree).toMatchObject({ gained: 1, lost: 0 });
    expect(results.pairedPasses.searchFirstHybrid.intervalPP).toEqual([0, 0]);
  });
});
