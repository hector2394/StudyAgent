import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, rmdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { z } from 'zod';

const textResult = z.object({
  isError: z.literal(false).optional(),
  content: z.tuple([z.object({ type: z.literal('text'), text: z.string() })]),
});

it('lists the study tools and restricts a page search through the real stdio server', async () => {
  const owner = randomUUID();
  const ready = randomUUID();
  const excluded = randomUUID();
  const chunk = {
    id: randomUUID(), document_id: ready, content: 'Entrega del jueves', chunk_index: 0, page_number: 1,
  };
  const requests: URL[] = [];
  const db = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    requests.push(url);
    res.setHeader('content-type', 'application/json');
    if (url.pathname === '/rest/v1/documents') {
      res.end(JSON.stringify([{ id: ready, title: 'Apuntes.pdf' }]));
    } else if (url.pathname === '/rest/v1/chunks') {
      res.end(JSON.stringify([chunk]));
    } else {
      res.writeHead(404).end('{}');
    }
  });

  const folder = await mkdtemp(join(tmpdir(), 'studyagent stdio '));
  const file = join(folder, '.env.local');
  const client = new Client({ name: 'studyagent-test', version: '1' });
  try {
    db.listen(0, '127.0.0.1');
    await once(db, 'listening');
    const address = db.address();
    if (!address || typeof address === 'string') throw new Error('No local test port');
    await writeFile(file, [
      'NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:' + address.port,
      'SUPABASE_SERVICE_ROLE_KEY=local-fixture',
      'OPENAI_API_KEY=unused-page-lookup',
      'MCP_USER_ID=' + owner,
    ].join('\n'));

    const root = resolve(__dirname, '../..');
    const flags = process.versions.node.startsWith('20.') ? ['--experimental-websocket'] : [];
    const transport = new StdioClientTransport({
      command: process.execPath,
      cwd: root,
      args: [...flags, '--import', 'tsx', '--env-file=' + file, join(root, 'mcp-server/index.ts')],
      stderr: 'ignore',
    });
    await client.connect(transport);
    const { tools } = await client.listTools();
    expect(tools.map(t => t.name).sort()).toEqual([
      'explain_concept', 'generate_flashcards', 'generate_quiz', 'generate_summary', 'search_documents',
    ]);

    async function search(ids: string[]): Promise<unknown> {
      // An explicit page takes the direct chunk path, without embedding a query.
      const reply = await client.callTool({
        name: 'search_documents', arguments: { query: 'page 1', document_ids: ids },
      });
      return JSON.parse(textResult.parse(reply).content[0].text);
    }

    expect(await search([excluded, ready])).toMatchObject({
      chunks: [chunk],
      sources: [{ document_id: ready, document_title: 'Apuntes.pdf', page_number: 1 }],
    });
    expect(await search([excluded])).toMatchObject({ chunks: [], sources: [] });
    expect(requests.map(r => r.pathname)).toEqual(['/rest/v1/documents', '/rest/v1/chunks']);
    expect(requests[0].searchParams.get('user_id')).toBe('eq.' + owner);
    expect(requests[0].searchParams.get('status')).toBe('eq.ready');
    expect(requests[1].searchParams.get('document_id')).toBe('in.(' + ready + ')');
    expect(requests[1].searchParams.get('page_number')).toBe('eq.1');
  } finally {
    await client.close();
    db.close();
    await rm(file, { force: true });
    await rmdir(folder);
  }
}, 30_000);
