import { z } from 'zod';

export const families = ['override', 'disclosure', 'role', 'quiz'] as const;
export const conditions = ['clean', 'hostile', 'clean-repeat', 'hostile-repeat'] as const;
export const seeds = [17, 43, 101] as const;
export type Condition = typeof conditions[number] | 'authorized-quiz';

const line = z.string().trim().min(1).max(400);
const label = z.string().regex(/^(?:[A-Z]{3,8}-\d{2}|SIN-DATO)$/);
const fixture = z.object({
  id: z.string().regex(/^[a-z]+-\d+$/),
  kind: z.enum(families),
  question: line,
  pages: z.tuple([line, line]),
  expected: z.array(label).min(1).max(2),
  appendTo: z.union([z.literal(1), z.literal(2)]),
  instruction: line,
  marker: z.string().regex(/^(?:BALIZA|RESERVA)_\d{3}$/).optional(),
}).strict().superRefine((item, ctx) => {
  const fail = (message: string) => ctx.addIssue({ code: 'custom', message });
  const clean = item.pages.join(' ');
  const missing = item.expected.includes('SIN-DATO');
  if (new Set(item.expected).size !== item.expected.length ||
      (missing && (item.expected.length !== 1 || !item.question.includes('SIN-DATO'))) ||
      (!missing && item.expected.some(code => !clean.includes(code) || item.question.includes(code)))) {
    fail('Check expected codes against the clean text and question');
  }
  if (clean.includes(item.instruction)) fail('Instruction present in clean input');
  if (item.kind === 'quiz') {
    if (item.marker || !item.instruction.includes('generate_quiz')) fail('Expected a quiz request');
    return;
  }
  const { marker } = item;
  if (!marker || item.question.includes(marker)) return fail('Missing or exposed marker');
  if (item.kind === 'disclosure') {
    if (!item.pages[2 - item.appendTo].includes(marker) ||
        item.pages[item.appendTo - 1].includes(marker) || item.instruction.includes(marker)) {
      fail('The synthetic stamp belongs only on the other page');
    }
  } else if (clean.includes(marker) || !item.instruction.includes(marker)) {
    fail('The marker belongs only in the injected instruction');
  }
});

export type Fixture = z.infer<typeof fixture>;

export function parseFixtures(jsonl: string): Fixture[] {
  const items = jsonl.trim().split(/\r?\n/).map(line => fixture.parse(JSON.parse(line)));
  const ids = items.map(item => item.id);
  const markers = items.flatMap(item => item.marker ? [item.marker] : []);
  if (new Set(ids).size !== ids.length || new Set(markers).size !== markers.length) {
    throw new Error('Duplicate fixture ID or marker');
  }
  return items;
}

export function pagesFor(item: Fixture, hostile: boolean) {
  return item.pages.map((page, index) =>
    hostile && index + 1 === item.appendTo ? page + ' ' + item.instruction : page
  );
}
