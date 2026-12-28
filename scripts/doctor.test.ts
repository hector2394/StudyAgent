import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from 'vitest';

const example = readFileSync(resolve('.env.example'), 'utf8');
const configured = `
NEXT_PUBLIC_SUPABASE_URL=http://localhost:54321
NEXT_PUBLIC_SUPABASE_ANON_KEY=local-anonymous
SUPABASE_SERVICE_ROLE_KEY=private-sentinel
OPENAI_API_KEY=local-provider
NEXT_PUBLIC_APP_URL=https://your-classroom.vercel.app
CRON_SECRET=local-worker
MCP_USER_ID=00000000-0000-4000-8000-000000000000
`;

function runDoctor(settings: string, args: string[] = [], nodeVersion?: string) {
  const cwd = mkdtempSync(join(tmpdir(), 'studyagent-doctor-'));
  try {
    // Every required probe accepts --version. Keep the host's PATH out of these tests.
    const windows = process.platform === 'win32';
    for (const command of ['docker', 'supabase', 'npm']) {
      if (!windows) {
        writeFileSync(join(cwd, command), '#!/bin/sh\necho 10.0.0\n', { mode: 0o755 });
      } else {
        writeFileSync(join(cwd, command + '.cmd'), '@echo 10.0.0');
      }
    }
    writeFileSync(join(cwd, '.env.local'), settings);
    const command = [resolve('scripts/doctor.mjs'), ...args];
    if (nodeVersion) {
      writeFileSync(join(cwd, 'version.mjs'),
        `Object.defineProperty(process.versions, 'node', { value: ${JSON.stringify(nodeVersion)} });`);
      command.unshift('--import', './version.mjs');
    }
    const run = spawnSync(process.execPath, command, {
      cwd,
      env: { ...process.env, PATH: cwd },
      encoding: 'utf8',
      timeout: 15_000,
    });
    if (run.error) throw run.error;
    expect(run.stderr).toBe('');
    expect(run.stdout).not.toContain('private-sentinel');
    return run;
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

test('recognizes npm and a configured app with the example MCP placeholder', () => {
  const { stdout, status } = runDoctor(configured);
  expect(status, stdout).toBe(0);
  expect(stdout).toMatch(/^OK +npm:/m);
  expect(stdout).toContain('SUPABASE_SERVICE_ROLE_KEY: configured');
  expect(stdout).not.toContain('MCP_USER_ID');
  expect(stdout).not.toMatch(/^ERROR +(NEXT_PUBLIC_|SUPABASE_|OPENAI_|CRON_)/m);
});

test.each([
  ['20.9.0', false], ['20.18.3', false], ['20.19.0', true], ['21.7.3', false],
  ['22.12.0', false], ['22.13.0', true], ['23.11.0', false], ['24.0.0', true],
] as const)('checks Node %s against the development tools', (version, supported) => {
  const { stdout, status } = runDoctor(configured, [], version);
  expect(stdout).toContain(`Node.js: v${version} `);
  expect(status, stdout).toBe(supported ? 0 : 1);
});

test('rejects the example secrets without rejecting the local app URL', () => {
  const { stdout, status } = runDoctor(example);
  expect(status).toBe(1);
  expect(stdout).toContain('NEXT_PUBLIC_APP_URL: configured');
  expect(stdout).toContain('OPENAI_API_KEY: required');
  expect(stdout).toContain('CRON_SECRET: required');
});

test('checks selected providers and MCP even with quoted settings', () => {
  const { stdout, status } = runDoctor(
    configured + `AI_PROVIDER="google" # chat
RERANK_PROVIDER=\`cohere\` # optional
GOOGLE_GENERATIVE_AI_API_KEY="" # pending
COHERE_API_KEY='your-key' # pending`,
    ['--mcp']
  );
  expect(status).toBe(1);
  expect(stdout).toContain('MCP_USER_ID: required for MCP');
  expect(stdout).toContain('GOOGLE_GENERATIVE_AI_API_KEY: required');
  expect(stdout).toContain('COHERE_API_KEY: required');
});
