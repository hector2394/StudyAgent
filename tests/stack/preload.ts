import { z } from 'zod';
import { appUrl, apiUrl, stackFetch } from './provider';

z.object({
  NEXT_PUBLIC_SUPABASE_URL: z.literal(apiUrl),
  NEXT_PUBLIC_APP_URL: z.literal(appUrl),
  OPENAI_API_KEY: z.literal('local-stack-only'),
}).parse(process.env);

globalThis.fetch = stackFetch(globalThis.fetch);
