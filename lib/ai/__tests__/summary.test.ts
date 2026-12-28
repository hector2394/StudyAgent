import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AI_CONFIG } from '../config';
import { buildSummaryNotesPrompt, buildSummaryPrompt } from '../prompts';
import { planSummary, summarize } from '../summary';

const signal = new AbortController().signal;
const answer = (text: string) => ({
  text,
  finishReason: 'stop',
  usage: { promptTokens: 50, completionTokens: 20 },
});

describe('summary input budget', () => {
  it('counts UTF-8 bytes and separators when a new page exactly fills the batch', () => {
    const first = 'á'.repeat(8190);
    expect(planSummary([first, 'xy', 'z'], true)).toEqual([first + '\n\nxy', 'z']);
    expect(planSummary([first, 'xyz'], true)).toEqual([first, 'xyz']);
    expect(planSummary([first, 'xyz'], false)).toEqual([first + '\n\nxyz']);
  });

  it('rejects oversize chunks and the first batch beyond the limit without dropping text', () => {
    const pages = Array.from({ length: 6 }, (_, i) => String(i).repeat(16384));
    expect(planSummary(pages, true)).toEqual(pages);
    expect(planSummary([...pages, 'x'], true)).toBeNull();
    expect(planSummary(['🦉'.repeat(4097)], true)).toBeNull();
    expect(planSummary(['á'.repeat(32768)], false)).toHaveLength(1);
    expect(planSummary(['á'.repeat(32768), 'z'], false)).toBeNull();
    expect(planSummary([], true)).toBeNull();
  });
});

describe('summary execution', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reduces ordered notes once and reports complete usage without sending any text to stderr', async () => {
    const rates = AI_CONFIG.observability;
    const original = { ...rates };
    Object.assign(rates, { chatInputCostUsdPerMillion: 2, chatOutputCostUsdPerMillion: 3 });
    try {
      const generate = vi.fn()
        .mockResolvedValueOnce(answer('Nota A'))
        .mockResolvedValueOnce(answer('Nota B'))
        .mockResolvedValueOnce(answer('Resumen de ambas'));
      const result = await summarize(['texto de A', 'texto de B'], 'long', signal, generate);
      expect(result).toBe('Resumen de ambas');
      expect(generate.mock.calls).toEqual([
        [{ prompt: buildSummaryNotesPrompt('texto de A'), maxTokens: 384, abortSignal: signal }],
        [{ prompt: buildSummaryNotesPrompt('texto de B'), maxTokens: 384, abortSignal: signal }],
        [{ prompt: buildSummaryPrompt('Nota A\n\nNota B', 'long'), maxTokens: 2000, abortSignal: signal }],
      ]);
      expect(vi.mocked(console.error).mock.calls).toEqual([['[ai/summary]', {
        status: 'ok', batches: 2, calls: 3, metered: 3, elapsed_ms: expect.any(Number),
        reported_input_tokens: 150, reported_output_tokens: 60, estimated_cost_usd: 0.00048,
      }]]);
    } finally {
      Object.assign(rates, original);
    }
  });

  it.each([
    answer('  '),
    answer('á'.repeat(1025)),
    { ...answer('partial'), finishReason: 'length' },
  ])('stops on an invalid note before reduction', async response => {
    const generate = vi.fn().mockResolvedValue(response);
    expect(await summarize(['a', 'b'], 'medium', signal, generate)).toBeNull();
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it.each([2, 3])('discards all notes on provider failure at call %i', async failed => {
    let calls = 0;
    const generate = vi.fn(async () => {
      if (++calls === failed) throw new Error('confidential response');
      return answer('confidential note');
    });
    expect(await summarize(['a', 'b'], 'long', signal, generate)).toBeNull();
    expect(generate).toHaveBeenCalledTimes(failed);
    expect(console.error).toHaveBeenCalledWith('[ai/summary]', expect.objectContaining({
      status: 'error', calls: failed, metered: failed - 1, estimated_cost_usd: null,
    }));
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain('confidential');
  });

  it('discards a late reply even if the provider ignores cancellation', async () => {
    const controller = new AbortController();
    const generate = vi.fn(async () => {
      controller.abort();
      return answer('late');
    });
    expect(await summarize(['a', 'b'], 'medium', controller.signal, generate)).toBeNull();
    expect(generate).toHaveBeenCalledTimes(1);
    expect(console.error).toHaveBeenCalledWith('[ai/summary]', expect.objectContaining({ status: 'aborted' }));
  });

  it('does not infer a price from missing token counts', async () => {
    const generate = vi.fn().mockResolvedValue({ ...answer('done'), usage: undefined });
    expect(await summarize(['a'], 'short', signal, generate)).toBe('done');
    expect(console.error).toHaveBeenCalledWith('[ai/summary]', expect.objectContaining({
      metered: 0, estimated_cost_usd: null,
    }));
  });
});
