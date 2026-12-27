import { expect, test } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import { z } from 'zod';
import type { Database } from '../../lib/supabase/types';

const settings = z.object({
  NEXT_PUBLIC_SUPABASE_URL: z.string().url(),
  NEXT_PUBLIC_SUPABASE_ANON_KEY: z.string().min(1),
  E2E_USER_EMAIL: z.string().email(),
  E2E_USER_PASSWORD: z.string().min(1),
}).safeParse(process.env);

test('a saved citation opens page two of the private upload by keyboard', async ({ page, request }) => {
  test.skip(!settings.success, 'Set the public Supabase settings and E2E account credentials.');
  if (!settings.success) return;

  const env = settings.data;
  const supabase = createClient<Database>(
    env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    { auth: { persistSession: false, autoRefreshToken: false } }
  );
  const { data: { user }, error } = await supabase.auth.signInWithPassword({
    email: env.E2E_USER_EMAIL, password: env.E2E_USER_PASSWORD,
  });
  if (error || !user) throw new Error('Could not sign in the citation fixture account');

  await page.setContent('<p style="break-after:page">Overview</p><p>Review after three days.</p>');
  const pdf = await page.pdf();
  await page.goto('/login?redirect=/documents');
  await page.getByLabel('Email').fill(env.E2E_USER_EMAIL);
  await page.getByLabel('Password').fill(env.E2E_USER_PASSWORD);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await expect(page.getByRole('heading', { name: 'Documentos' })).toBeVisible();

  const upload = await page.request.post('/api/upload', {
    multipart: { file: { name: 'Review.pdf', mimeType: 'application/pdf', buffer: pdf } },
  });
  expect(upload.ok()).toBe(true);
  const { document_id } = z.object({ document_id: z.string().uuid() }).parse(await upload.json());
  const conversationId = crypto.randomUUID();
  const path = `/api/documents/${document_id}`;
  try {
    // Persist the same search result as chat without requiring a generation provider.
    await supabase.from('conversations').insert({
      id: conversationId, user_id: user.id, title: 'Review schedule',
    }).throwOnError();
    const sources = [{ document_id, document_title: 'Review.pdf', page_number: 2 }];
    await supabase.from('messages').insert({
      conversation_id: conversationId,
      role: 'assistant',
      content: { text: 'Review after three days.' },
      tool_calls: {
        toolCalls: [{ toolCallId: 'search', toolName: 'search_documents', args: {} }],
        toolResults: [{ toolCallId: 'search', result: { sources } }],
      },
    }).throwOnError();

    await page.goto(`/chat?conversation_id=${conversationId}`);
    const citation = page.getByRole('link', { name: /Review\.pdf.*página 2.*nueva pestaña/ });
    await expect(citation).toHaveAttribute('href', `${path}#page=2`);
    const opened = page.context().waitForEvent('response', r => new URL(r.url()).pathname === path);
    await citation.press('Enter');
    const response = await opened;
    expect(response.status()).toBe(200);
    expect(response.headers()['content-type']).toBe('application/pdf');

    const owned = await page.request.get(path);
    expect((await owned.body()).equals(pdf)).toBe(true);
    expect((await request.get(path)).status()).toBe(401);
  } finally {
    const cleanup = await page.request.delete(path);
    await supabase.from('conversations').delete().eq('id', conversationId).throwOnError();
    expect(cleanup.ok()).toBe(true);
  }
});
