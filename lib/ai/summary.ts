import { z } from 'zod';
import { AI_CONFIG } from './config';
import { buildSummaryNotesPrompt, buildSummaryPrompt } from './prompts';

const limits = AI_CONFIG.summary;
const bytes = (text: string) => new TextEncoder().encode(text).length;
const usageSchema = z.object({
  promptTokens: z.number().int().nonnegative(),
  completionTokens: z.number().int().nonnegative(),
});
const replySchema = z.object({
  text: z.string().refine(value => value.trim().length > 0),
  finishReason: z.literal('stop'),
});

type Generate = (request: {
  prompt: string;
  maxTokens: number;
  abortSignal: AbortSignal;
}) => Promise<{ usage?: unknown }>;

export function planSummary(chunks: string[], hierarchical: boolean) {
  const maxBytes = hierarchical ? limits.batchBytes : limits.directBytes;
  const parts: string[] = [];
  let size = 0;
  for (const chunk of chunks) {
    const length = bytes(chunk);
    if (!length || length > maxBytes) return null;
    if (!parts.length || size + 2 + length > maxBytes) {
      if (parts.length >= (hierarchical ? limits.maxBatches : 1)) return null;
      parts.push(chunk);
      size = length;
    } else {
      parts[parts.length - 1] += '\n\n' + chunk;
      size += 2 + length;
    }
  }
  return parts.length ? parts : null;
}

export async function summarize(
  parts: string[],
  length: 'short' | 'medium' | 'long',
  signal: AbortSignal,
  generate: Generate
) {
  const started = Date.now();
  let calls = 0;
  let metered = 0;
  let input = 0;
  let output = 0;
  let status: 'ok' | 'error' | 'aborted' = 'error';

  async function complete(prompt: string, maxTokens: number) {
    signal.throwIfAborted();
    calls++;
    const response = await generate({ prompt, maxTokens, abortSignal: signal });
    const usage = usageSchema.safeParse(response.usage);
    if (usage.success) {
      metered++;
      input += usage.data.promptTokens;
      output += usage.data.completionTokens;
    }
    signal.throwIfAborted();
    return replySchema.parse(response).text;
  }

  try {
    let source = parts[0];
    if (parts.length > 1) {
      const notes = [];
      for (const part of parts) {
        const note = await complete(buildSummaryNotesPrompt(part), limits.noteTokens);
        if (bytes(note) > limits.noteBytes) return null;
        notes.push(note);
      }
      source = notes.join('\n\n');
      if (bytes(source) > limits.batchBytes) return null;
    }
    const result = await complete(buildSummaryPrompt(source, length), AI_CONFIG.agent.maxTokensPerResponse);
    status = 'ok';
    return result;
  } catch {
    // Provider failures may contain prompt text. Never return partial notes.
    if (signal.aborted) status = 'aborted';
    return null;
  } finally {
    const rates = AI_CONFIG.observability;
    const cost = calls > 0 && calls === metered
      && rates.chatInputCostUsdPerMillion > 0 && rates.chatOutputCostUsdPerMillion > 0
      ? (input * rates.chatInputCostUsdPerMillion + output * rates.chatOutputCostUsdPerMillion) / 1e6
      : null;
    // stdout belongs to the MCP transport.
    console.error('[ai/summary]', {
      status, batches: parts.length, calls, metered, elapsed_ms: Date.now() - started,
      reported_input_tokens: input, reported_output_tokens: output, estimated_cost_usd: cost,
    });
  }
}
