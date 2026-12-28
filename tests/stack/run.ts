import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { apiUrl, appUrl } from './provider';

const step = (name: string) => console.log('[stack/verify] ' + name);

function verify() {
  const local = z.object({
    API_URL: z.literal(apiUrl),
    ANON_KEY: z.string().min(1),
    SERVICE_ROLE_KEY: z.string().min(1),
  }).parse(JSON.parse(readFileSync(0, 'utf8')));

  const env: NodeJS.ProcessEnv = {
    NODE_ENV: 'production',
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH,
    CI: 'true',
    NEXT_TELEMETRY_DISABLED: '1',
    NEXT_PUBLIC_APP_URL: appUrl,
    NEXT_PUBLIC_SUPABASE_URL: apiUrl,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: local.ANON_KEY,
  };
  step('Building Next.js for the local gateway');
  const build = spawnSync(process.execPath, ['node_modules/next/dist/bin/next', 'build'], {
    env, stdio: 'ignore',
  });
  if (build.status !== 0) throw new Error();

  step('Checking upload, worker authorization, vector search, chat reload and account isolation');
  const browser = spawnSync(process.execPath, [
    'node_modules/@playwright/test/cli.js', 'test', '--config', 'tests/stack/playwright.config.ts',
  ], {
    encoding: 'utf8',
    env: {
      ...env,
      SUPABASE_SERVICE_ROLE_KEY: local.SERVICE_ROLE_KEY,
      CRON_SECRET: randomBytes(32).toString('hex'),
      OPENAI_API_KEY: 'local-stack-only',
    },
  });
  // Browser errors can contain requests, credentials and account details.
  // Emit the source line for diagnosis, never the raw report or server log.
  const report: unknown = JSON.parse(browser.stdout);
  if (browser.status !== 0) {
    const line = z.object({ location: z.object({ line: z.number().int() }) });
    const error = z.object({ error: line });
    const test = z.object({ results: z.array(error) });
    const spec = z.object({ tests: z.array(test) });
    const suite = z.object({ specs: z.array(spec) });
    const failure = z.object({ suites: z.array(suite) }).safeParse(report);
    const at = failure.data?.suites[0]?.specs[0]?.tests[0]?.results[0]?.error.location.line;
    if (at) console.error('[stack/verify] Browser assertion at line ' + at);
    throw new Error();
  }
  z.object({
    errors: z.tuple([]),
    stats: z.object({
      expected: z.literal(1), skipped: z.literal(0), unexpected: z.literal(0), flaky: z.literal(0),
    }),
  }).parse(report);
  step('Passed the production browser test with scripted model responses');
}

try {
  verify();
} catch {
  console.error('[stack/verify] Failed during the preceding stage');
  process.exitCode = 1;
}
