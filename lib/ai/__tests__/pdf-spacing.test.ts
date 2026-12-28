import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { __ingestTestUtils } from '../ingest';

const { parsePageText } = __ingestTestUtils;

function span(str: string, x: number, width: number, y = 499) {
  return { str, dir: 'ltr', width, transform: [15, 0, 0, 15, x, y] };
}

describe('PDF text item boundaries', () => {
  it('extracts both identifiers from the original two-page fixture', async () => {
    const parse = await __ingestTestUtils.loadPdfParse();
    const { pages } = await parse(await readFile('tests/fixtures/pdf-spacing.pdf'));
    expect(pages).toEqual([
      { pageNumber: 1, text: 'Las parcelas de control no recibieron fertilizante. Su código es SETO-67.' },
      { pageNumber: 2, text: 'El ejercicio de eco está en la pista CUEVA-74.' },
    ]);
  });

  it('keeps kerned glyphs in the same word on a shared baseline', () => {
    // Measured text runs from a Chromium-printed study handout.
    const items = [span('fertilizante. Su código es SET', 57, 196.765), span('O-67.', 253.5, 37.515)];
    expect(parsePageText({ items })).toBe('fertilizante. Su código es SETO-67.');
  });

  it('preserves explicit spaces and adjacent digits without inventing spaces', () => {
    const items = [
      span('El código ', 57, 221.792),
      span('TORNO-1', 278.5, 67.229),
      span('1.', 344.6, 12.51),
    ];
    expect(parsePageText({ items })).toBe('El código TORNO-11.');
  });

  it('keeps a word boundary across visible gaps, lines and large overlaps', () => {
    const items = [
      span('Una', 10, 25), span('cita', 39, 20), span('con', 59, 21, 475),
      span('espacios', 10, 61, 475),
    ];
    expect(parsePageText({ items })).toBe('Una cita con espacios');
  });

  it('keeps a visible hyphen when an identifier wraps to the same margin', () => {
    const items = [
      span('El ejercicio de eco está en la pista CUEV', 57, 272.637, 521.5),
      span('A-', 328.5, 15, 521.5),
      span('74.', 57, 20.852),
    ];
    expect(parsePageText({ items })).toBe('El ejercicio de eco está en la pista CUEVA-74.');
  });

  it('does not cross columns, paragraphs or a separated dash', () => {
    const label = span('Código CAL-', 57, 290, 521.5);
    for (const next of [span('46', 360, 20), span('46', 57, 20, 407), span('46', 57, 20, 544)]) {
      expect(parsePageText({ items: [label, next] })).toBe('Código CAL- 46');
    }
    const items = [span('Coste -', 57, 70, 521.5), span('46', 57, 20)];
    expect(parsePageText({ items })).toBe('Coste - 46');
  });

  it('distinguishes a hyphen in its own run from a standalone dash', () => {
    const word = span('CUEVA', 57, 55, 521.5);
    const number = span('74.', 57, 20.852);
    const joined = span('-', 112, 5, 521.5);
    const separate = span('-', 116, 5, 521.5);
    expect(parsePageText({ items: [word, joined, number] })).toBe('CUEVA-74.');
    expect(parsePageText({ items: [word, separate, number] })).toBe('CUEVA - 74.');
  });

  it.each([
    { str: 'B' },
    { ...span('B', 35, 24), dir: 'rtl' },
    { ...span('B', 35, 24), transform: [0, 15, -15, 0, 35, 499] },
    { ...span('B', 35, 24), transform: [15, 0, 0, 15, NaN, 499] },
    { ...span('B', 35, 24), width: 0 },
  ])('separates text with unsupported geometry %#', next => {
    expect(parsePageText({ items: [span('A', 10, 25), next] })).toBe('A B');
  });

  it('rejects malformed pages and keeps usable text around missing items', () => {
    expect(() => parsePageText({ items: null })).toThrow(/pagina invalida/);
    expect(parsePageText({ items: [{ str: 'Una' }, null, { str: 'cita' }] })).toBe('Una cita');
  });
});
