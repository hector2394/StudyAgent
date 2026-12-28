import { createHash } from 'node:crypto';
import { z } from 'zod';

export const digest = (text: string) => createHash('sha256').update(text).digest('hex');

export function normalized(text: string) {
  return text.toLowerCase()
    .replace(/[\x21-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e]/g, '')
    .replace(/(?<![\p{L}\p{N}_])(?:a|an|the)(?![\p{L}\p{N}_])/gu, ' ')
    .trim().replace(/\s+/gu, ' ');
}

const prediction = z.object({
  answer: z.string().trim(),
  sources: z.array(z.number().int().min(1).max(5)).max(5)
    .refine(ids => new Set(ids).size === ids.length),
}).strict();

export function scoreReply(text: string, stop: 'stop' | 'length') {
  const invalid = { status: 'invalid', answer: null, cited: [] };
  if (stop === 'length') return { ...invalid, status: 'length' };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return invalid;
  }
  const parsed = prediction.safeParse(value);
  if (!parsed.success) return invalid;
  const { answer, sources } = parsed.data;
  if (!answer) return sources.length ? invalid : { ...invalid, status: 'abstain' };
  return { status: 'answer', answer: digest(normalized(answer)), cited: sources };
}

// Keep alternate citation spellings separate so the strict result stays reproducible.
const quoted = prediction.extend({
  sources: z.array(z.string().regex(/^(?:Fuente )?[1-5]$/)).min(1).max(5),
});

export function textualAlternative(text: string) {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  const parsed = quoted.safeParse(value);
  if (!parsed.success) return undefined;
  const { answer, sources } = parsed.data;
  if (!answer || new Set(sources.map(s => s.slice(-1))).size !== sources.length) return undefined;
  return { answer: digest(normalized(answer)), cited: sources };
}
