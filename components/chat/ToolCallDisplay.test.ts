import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ToolCallDisplay } from './ToolCallDisplay';

const document = {
  document_id: '22222222-2222-4222-8222-222222222222',
  document_title: 'Método Aurora',
};

function renderSources(sources: unknown[]) {
  return renderToStaticMarkup(createElement(ToolCallDisplay, {
    toolName: 'search_documents',
    state: 'result',
    result: { sources },
  }));
}

describe('retrieved sources', () => {
  it('links each distinct page once and names the new tab', () => {
    const html = renderSources([2, 2, 4].map(page_number => ({ ...document, page_number })));
    expect(html.match(/<a /g)).toHaveLength(2);
    expect(html).toContain(`href="/api/documents/${document.document_id}#page=2"`);
    expect(html).toContain(`href="/api/documents/${document.document_id}#page=4"`);
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toMatch(/Método Aurora.*página 2.*nueva pestaña/);
  });

  it.each([null, undefined, 0, -2, 1.5, '3'])('falls back to the row for page %s', (page_number) => {
    const html = renderSources([{ ...document, page_number }]);
    expect(html).toContain(`href="/documents#document-${document.document_id}"`);
    expect(html).not.toContain('target="_blank"');
  });

  it('ignores a path in place of a document ID', () => {
    const html = renderSources([{ ...document, document_id: '../other', page_number: 1 }]);
    expect(html).not.toContain('<a ');
  });
});
