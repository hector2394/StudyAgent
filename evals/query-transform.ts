import { generateText } from 'ai';
import { z } from 'zod';
import { AI_CONFIG, type QueryTransform } from '../lib/ai/config';
import { getChatModel } from '../lib/ai/provider';
import { buildQueryTransformPrompt } from '../lib/ai/prompts';
import type { TransformStatus } from './types';

const validText = z.string().trim().min(1).max(600)
  .refine(text => !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(text) && !/^[{[<`]/.test(text));

type Generate = (prompt: string, signal: AbortSignal) => Promise<{ text: string; finishReason: string }>;

const generate: Generate = (prompt, abortSignal) => generateText({
  model: getChatModel(),
  prompt,
  temperature: 0,
  maxTokens: AI_CONFIG.evaluation.transformMaxTokens,
  maxRetries: 0,
  abortSignal,
});

export async function prepareQuery(
  question: string,
  mode: QueryTransform,
  complete: Generate = generate
): Promise<{ text: string; status: TransformStatus }> {
  if (mode === 'none') return { text: question, status: 'direct' };

  const prompt = buildQueryTransformPrompt(question, mode);
  const signal = AbortSignal.timeout(AI_CONFIG.evaluation.transformTimeoutMs);
  try {
    const { text, finishReason } = await complete(prompt, signal);
    const parsed = validText.safeParse(text);
    if (finishReason !== 'stop' || !parsed.success) return { text: question, status: 'invalid' };
    return { text: parsed.data, status: parsed.data === question ? 'unchanged' : 'changed' };
  } catch {
    // Surface the fallback in the report without recording provider errors or generated text.
    return { text: question, status: 'error' };
  }
}
