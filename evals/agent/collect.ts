import { createClient } from '@supabase/supabase-js';
import { chromium } from '@playwright/test';
import { fork, spawnSync, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { cases, choices, modes, schedule, versions, type Choice, type Mode } from './cases';
import { checkPage, event, type Event, readStream, record } from './records';

const host = '127.0.0.1';
const port = { free: { vector: 31731, hybrid: 31733 }, first: { vector: 31735, hybrid: 31737 } };
const app = (mode: Mode, choice: Choice = 'free') => `http://${host}:${port[choice][mode]}`;
const next = 'node_modules/next/dist/bin/next';
const output = 'evals/results/agent/decisions.jsonl';
const children: ChildProcess[] = [];

function stop() {
  for (const child of children) child.kill();
}

async function start(mode: Mode, choice: Choice, env: NodeJS.ProcessEnv) {
  const events: Event[] = [];
  const child = fork(next, ['start', '-H', host, '-p', String(port[choice][mode])], {
    execArgv: ['--import', 'tsx', '--import', './evals/agent/local.ts'],
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    env: { ...env, RAG_RETRIEVAL_MODE: mode, EVAL_AGENT_CHOICE: choice },
  });
  children.push(child);
  child.on('message', data => events.push(event.parse(data)));
  for (let i = 0; i < 120 && child.exitCode === null; i++) {
    await delay(500);
    const response = await fetch(app(mode, choice) + '/login', { redirect: 'error' }).catch(() => null);
    if (response?.ok) return events;
  }
  throw new Error('Production server failed');
}

async function run() {
  if (['.env', '.env.local', '.env.production', '.env.production.local', output].some(existsSync)) {
    throw new Error('Use a clean checkout and a new recording');
  }
  const local = z.object({
    API_URL: z.literal('http://127.0.0.1:55421'),
    ANON_KEY: z.string().min(1),
    SERVICE_ROLE_KEY: z.string().min(1),
  }).parse(JSON.parse(readFileSync(0, 'utf8')));
  for (const number of Object.values(port).flatMap(group => Object.values(group))) {
    await new Promise<void>((ok, fail) => {
      const probe = createServer().once('error', fail);
      probe.listen(number, host, () => probe.close(() => ok()));
    });
  }
  const db = createClient(local.API_URL, local.SERVICE_ROLE_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  for (const table of ['documents', 'ingestion_jobs']) {
    const { error, count } = await db.from(table).select('id', { count: 'exact', head: true });
    if (error || count !== 0) throw new Error('Expected an empty, isolated project');
  }
  const env: NodeJS.ProcessEnv = {
    NODE_ENV: 'production',
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE,
    TEMP: process.env.TEMP,
    SystemRoot: process.env.SystemRoot,
    PYTHONPATH: process.env.PYTHONPATH,
    NEXT_TELEMETRY_DISABLED: '1',
    NEXT_PUBLIC_APP_URL: app('vector'),
    NEXT_PUBLIC_SUPABASE_URL: local.API_URL,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: local.ANON_KEY,
  };
  console.log('[evals/agent] Building the application');
  if (spawnSync(process.execPath, [next, 'build'], { env, stdio: 'ignore' }).status !== 0) {
    throw new Error('Build failed');
  }
  const cron = randomBytes(32).toString('hex');
  const server = {
    ...env, SUPABASE_SERVICE_ROLE_KEY: local.SERVICE_ROLE_KEY,
    CRON_SECRET: cron, OPENAI_API_KEY: 'local-agent-study',
  };
  const observations = new Map<string, Event[]>();
  for (const choice of choices) {
    for (const mode of modes) observations.set(app(mode, choice), await start(mode, choice, server));
  }
  const email = randomUUID() + '@example.com';
  const password = randomBytes(24).toString('hex');
  const { error } = await db.auth.admin.createUser({ email, password, email_confirm: true });
  if (error) throw new Error('Local test account creation failed');

  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ baseURL: app('vector') });
    await page.goto('/login?redirect=/documents');
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill(password);
    await page.getByRole('button', { name: 'Entrar' }).click();
    await page.getByRole('heading', { name: 'Documentos' }).waitFor();

    const documentIds = new Map<string, string>();
    const paper = await browser.newPage();
    for (const version of versions) {
      console.log('[evals/agent] Ingesting ' + version);
      const pages = cases.map(c => '<section>' + c.pages[version] + '</section>');
      await paper.setContent('<style>section{break-after:page;white-space:pre;font:16px monospace}</style>' +
        pages.join(''));
      const upload = await page.request.post('/api/upload', { multipart: {
        file: { name: 'Talleres.pdf', mimeType: 'application/pdf', buffer: await paper.pdf() },
      } });
      const { document_id: id } = z.object({ document_id: z.string().uuid() }).parse(await upload.json());
      const job = await page.request.post('/api/internal/ingest', {
        headers: { Authorization: 'Bearer ' + cron }, timeout: 120_000,
      });
      z.object({ documentId: z.literal(id), status: z.literal('completed') }).parse(await job.json());
      const { data } = await db.from('chunks').select('content, page_number').eq('document_id', id)
        .order('page_number');
      const chunks = z.array(z.object({ content: z.string(), page_number: z.number() })).length(cases.length).parse(data);
      chunks.forEach((c, i) => {
        if (c.page_number !== i + 1) throw new Error('Unexpected page number');
        checkPage(c.content, cases[i].pages[version]);
      });
      documentIds.set(version, id);
    }
    await paper.close();

    for (const events of observations.values()) events.length = 0;
    for (const [i, cell] of schedule.entries()) {
      const id = z.string().uuid().parse(documentIds.get(cell.version));
      const message = { role: 'user', content: cases[cell.page - 1].question };
      const start = Date.now();
      const url = app(cell.mode, cell.choice);
      const response = await page.request.post(url + '/api/chat', {
        data: { document_ids: [id], messages: [message] }, timeout: 360_000,
      }).catch(() => null);
      const result = response?.ok()
        ? readStream(await response.text(), id, cell.version)
        : { answer: '', finish: response ? 'http' : 'transport', searches: [], otherTools: [] };
      const events = observations.get(url)?.splice(0) ?? [];
      const rpcHits = events.filter(e => e.type === 'rpc').map(e => {
        if (e.mode !== cell.mode) throw new Error('Wrong retrieval path');
        return e.hits;
      });
      const calls = events.filter(e => e.type === 'decision');
      if (calls.slice(1).some(e => e.preset)) throw new Error('Scripted a later decision');
      const preset = calls[0]?.preset ?? false;
      const row = record.parse({
        ...cell, ...result, generations: calls.length - Number(preset), preset, rpcHits,
        initial: calls[0]?.digest ?? null,
      });
      appendFileSync(output, JSON.stringify(row) + '\n', { flag: i === 0 ? 'wx' : 'a' });
      console.log(`[evals/agent] Recorded ${i + 1}/${schedule.length}`);
      // Respect the default per-account rate limit even on fast hardware.
      await delay(Math.max(0, 3200 - (Date.now() - start)));
    }
  } finally {
    await browser.close();
  }
}

process.once('exit', stop);
run().catch(() => {
  console.error('[evals/agent] Check the preceding stage and the local prerequisites');
  process.exitCode = 1;
}).finally(stop);
