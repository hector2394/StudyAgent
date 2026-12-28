import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { scripts } from '../../package.json';

const run = promisify(execFile);

it.each(['eval', 'mcp'] as const)('starts the %s script outside Next.js', async name => {
  const requests: string[] = [];
  const db = createServer((req, res) => {
    requests.push(new URL(req.url ?? '/', 'http://127.0.0.1').pathname);
    res.writeHead(200, { 'content-type': 'application/json' }).end('[]');
  });
  const dir = await mkdtemp(join(tmpdir(), 'studyagent cli '));
  try {
    db.listen(0, '127.0.0.1');
    await once(db, 'listening');
    const address = db.address();
    if (!address || typeof address === 'string') throw new Error('No local test port');

    // Keep the script's Node arguments, but never load the checkout's settings.
    const [command, ...args] = scripts[name].split(' ');
    expect(command).toBe('node');
    const settings = args.indexOf('--env-file=.env.local');
    expect(settings).toBeGreaterThanOrEqual(0);
    const file = join(dir, '.env.local');
    await writeFile(file, [
      'NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:' + address.port,
      'SUPABASE_SERVICE_ROLE_KEY=local-fixture',
      'OPENAI_API_KEY=unused',
      'MCP_USER_ID=' + randomUUID(),
    ].join('\n'));
    args[settings] = '--env-file=' + file;
    if (name === 'eval') {
      const dataset = join(dir, 'empty.jsonl');
      await writeFile(dataset, '');
      args.push(dataset);
    }

    const processResult = run(process.execPath, args, {
      cwd: resolve(__dirname, '../..'),
      env: { NODE_ENV: 'test' },
      timeout: 20_000,
    });
    processResult.child.stdin?.end();
    const { stdout, stderr } = await processResult;
    if (name === 'eval') {
      expect(stdout).toContain('dataset vacío');
      expect(requests).toEqual([]);
    } else {
      expect(stderr).toContain('ready (stdio)');
      expect(stdout).toBe('');
      expect(requests).toEqual(['/rest/v1/documents']);
    }
  } finally {
    db.close();
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);
