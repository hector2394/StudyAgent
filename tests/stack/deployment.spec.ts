import { expect, test, type Page } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import { randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { answer, apiUrl, appUrl } from './provider';

const settings = z.object({
  NEXT_PUBLIC_SUPABASE_URL: z.literal(apiUrl),
  NEXT_PUBLIC_APP_URL: z.literal(appUrl),
  OPENAI_API_KEY: z.literal('local-stack-only'),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),
  CRON_SECRET: z.string().min(32),
}).parse(process.env);

async function signIn(page: Page) {
  const local = createClient(apiUrl, settings.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const email = randomUUID() + '@example.com';
  const password = randomBytes(24).toString('hex');
  const { error } = await local.auth.admin.createUser({ email, password, email_confirm: true });
  if (error) throw new Error('Could not provision local test account');

  await page.goto('/login?redirect=/documents');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await expect(page.getByRole('heading', { name: 'Documentos' })).toBeVisible();
}

test('process a private upload once and persist the evidence-backed reply', async ({ page, browser, request }) => {
  await signIn(page);
  const uploaded = page.waitForResponse(r => r.url().endsWith('/api/upload') && r.request().method() === 'POST');
  await page.locator('input[type="file"]').setInputFiles('tests/fixtures/studyagent-demo.pdf');
  const upload = await uploaded;
  expect(upload.ok()).toBe(true);
  const { document_id: id } = z.object({ document_id: z.string().uuid() }).parse(await upload.json());
  const statusUrl = `/api/documents/${id}/status`;
  const worker = '/api/internal/ingest';
  const auth = { headers: { Authorization: 'Bearer ' + settings.CRON_SECRET } };
  const status = z.object({ status: z.string() });

  expect((await request.post(worker)).status()).toBe(401);
  expect(status.parse(await (await page.request.get(statusUrl)).json()).status).toBe('pending');
  const work = await request.post(worker, auth);
  expect(work.ok()).toBe(true);
  z.object({
    processed: z.literal(true), documentId: z.literal(id), status: z.literal('completed'),
  }).parse(await work.json());
  expect(status.parse(await (await page.request.get(statusUrl)).json()).status).toBe('ready');
  const idle = await request.get(worker, auth);
  expect(idle.ok()).toBe(true);
  z.object({ processed: z.literal(false) }).parse(await idle.json());

  const question = '¿Cuáles son los tres pasos del método Aurora?';
  await page.goto('/chat');
  await page.getByPlaceholder('Preguntale a tus apuntes...').fill(question);
  await page.getByRole('button', { name: 'Enviar' }).click();
  const reply = page.getByText(answer, { exact: true });
  await expect(reply).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('button', { name: 'Enviar' })).toBeVisible();
  await expect(page).toHaveURL(/conversation_id=/);
  const conversation = z.string().uuid().parse(new URL(page.url()).searchParams.get('conversation_id'));
  await page.reload();
  await expect(reply).toBeVisible();

  const other = await browser.newPage({ baseURL: appUrl });
  try {
    await signIn(other);
    expect((await other.request.get(statusUrl)).status()).toBe(404);
    const attempt = await other.request.post('/api/chat', {
      data: { conversation_id: conversation, messages: [{ role: 'user', content: question }] },
    });
    expect(attempt.status()).toBe(404);
  } finally {
    await other.close();
  }
});
