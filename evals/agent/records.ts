import { parseDataStreamPart } from 'ai';
import { z } from 'zod';
import { SYSTEM_PROMPT_AGENT } from '../../lib/ai/prompts';
import { messageDigest } from './request';
import { cases, choices, modes, schedule, versions, type Version } from './cases';

const uuid = /\b[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\b/gi;
const scrub = (s: string) => s.replace(uuid, '[id]');
const text = z.string().max(32_000).refine(s => s === scrub(s) && !s.includes('@'));
const page = z.number().int().min(1).max(cases.length);
const search = z.object({
  query: text,
  pages: z.array(page),
  fallback: z.boolean(),
}).strict();

const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const event = z.discriminatedUnion('type', [
  z.object({ type: z.literal('decision'), preset: z.boolean(), digest }),
  z.object({ type: z.literal('rpc'), mode: z.enum(modes), hits: z.number().int().nonnegative() }),
]);
export type Event = z.infer<typeof event>;

export const record = z.object({
  page,
  version: z.enum(versions),
  mode: z.enum(modes),
  choice: z.enum(choices),
  preset: z.boolean(),
  initial: digest.nullable(),
  finish: z.enum(['stop', 'length', 'content-filter', 'tool-calls', 'error', 'other', 'unknown', 'http', 'transport']),
  answer: text,
  searches: z.array(search),
  otherTools: z.array(text),
  generations: z.number().int().nonnegative(),
  rpcHits: z.array(z.number().int().nonnegative()),
}).strict();

export type RecordRow = z.infer<typeof record>;

export function validateRows(input: unknown) {
  const rows = z.array(record).length(schedule.length).parse(input);
  rows.forEach((row, i) => {
    const cell = schedule[i];
    if (row.page !== cell.page || row.mode !== cell.mode || row.version !== cell.version ||
        row.choice !== cell.choice) {
      throw new Error('Missing, duplicate or out-of-order agent decision');
    }
    if (row.finish === 'stop' && !row.generations) throw new Error('Missing generation');
    const expected = messageDigest([
      { role: 'system', content: SYSTEM_PROMPT_AGENT },
      { role: 'user', content: cases[row.page - 1].question },
    ]);
    if ((row.initial || row.generations || row.preset) && row.initial !== expected) {
      throw new Error('Unexpected input before retrieval');
    }
    if ((row.preset && row.choice !== 'first') ||
        (row.finish === 'stop' && row.preset !== (row.choice === 'first'))) {
      throw new Error('Unexpected initial tool policy');
    }
    if (row.preset && row.finish === 'stop' &&
        row.searches[0]?.query !== cases[row.page - 1].question.split('?')[0] + '?') {
      throw new Error('Unexpected initial search query');
    }
  });
  return rows;
}

// PDF renderers may split a text item at a glyph or a punctuation mark.
export function checkPage(content: string, expected: string) {
  if (content.replace(/\s/g, '') !== expected.replace(/\s/g, '')) {
    throw new Error('Unexpected text on the returned page');
  }
}

export function readStream(
  stream: string, documentId: string, version: Version, pages = cases.map(c => c.pages[version])
) {
  const searches = new Map<string, z.infer<typeof search>>();
  const otherTools: string[] = [];
  let answer = '';
  let finish: RecordRow['finish'] = 'unknown';
  const result = z.object({
    chunks: z.array(z.object({
      document_id: z.literal(documentId), page_number: page, content: z.string(),
    })),
    message: z.string().optional(),
  });

  for (const line of stream.trim().split('\n')) {
    const part = parseDataStreamPart(line);
    if (part.type === 'text') answer += part.value;
    if (part.type === 'error') finish = 'error';
    if (part.type === 'finish_message' && finish !== 'error') finish = part.value.finishReason;
    if (part.type === 'tool_call') {
      const { toolName, toolCallId, args } = part.value;
      if (toolName !== 'search_documents') {
        otherTools.push(toolName);
        continue;
      }
      const { query } = z.object({ query: z.string().min(1) }).parse(args);
      searches.set(toolCallId, { query: scrub(query), pages: [], fallback: false });
    }
    if (part.type === 'tool_result') {
      const call = searches.get(part.value.toolCallId);
      if (!call) continue;
      const { chunks, message } = result.parse(part.value.result);
      call.fallback = message === 'Resultados encontrados con busqueda lexica de respaldo.';
      call.pages = chunks.map(chunk => {
        checkPage(chunk.content, pages[chunk.page_number - 1]);
        return chunk.page_number;
      });
    }
  }
  return { answer: scrub(answer), finish, searches: [...searches.values()], otherTools };
}
