import { expect, it } from 'vitest';
import { buildCitedAnswerPrompt, buildRagPrompt } from '../../lib/ai/prompts';
import { digest, normalized, scoreReply, textualAlternative } from '../answers/score';

it('uses the same numbered context in the same order as the RAG evaluator', () => {
  const sources = ['Fourth', 'First', 'Third', 'Second', 'Fifth'];
  const prompt = buildCitedAnswerPrompt('Which?', sources);
  const ordinary = buildRagPrompt('Which?', sources.map(content => ({ content })));
  expect(prompt.split('Which?')[0]).toBe(ordinary.split('Which?')[0]);
  expect(prompt.match(/Which\?/g)).toHaveLength(1);
});

it('matches normalized short answers without guessing aliases', () => {
  expect(normalized(' The   U.S.A. ')).toBe('usa');
  expect(normalized('An apple, a pear.')).toBe('apple pear');
  expect(normalized('Athens and Théa')).toBe('athens and théa');
  expect(normalized('NYC')).not.toBe(normalized('New York City'));
  const text = JSON.stringify({ answer: 'The Olive', sources: [5, 2] });
  expect(scoreReply(text, 'stop')).toEqual({ status: 'answer', answer: digest('olive'), cited: [5, 2] });
  expect(scoreReply(text, 'length')).toEqual({ status: 'length', answer: null, cited: [] });
});

it('separates abstention from an uncited answer and a malformed reply', () => {
  expect(scoreReply('{"answer":"","sources":[]}', 'stop').status).toBe('abstain');
  expect(scoreReply('{"answer":"No","sources":[]}', 'stop')).toEqual({
    status: 'answer', answer: digest('no'), cited: [],
  });
  for (const text of [
    'No', '{"answer":"No"}', '{"answer":"No","sources":[1],"extra":1}',
    '{"answer":"","sources":[3]}', '{"answer":"No","sources":["2"]}',
    '{"answer":"No","sources":[1,1]}', '{"answer":"No","sources":[0]}',
    '{"answer":"No","sources":[6]}', '{"answer":"No","sources":[1.5]}',
  ]) {
    expect(scoreReply(text, 'stop')).toEqual({ status: 'invalid', answer: null, cited: [] });
  }
});

it('isolates the alternate reading of source numbers from strict scoring', () => {
  const valid = '{"answer":"One","sources":["1","Fuente 2"]}';
  expect(scoreReply(valid, 'stop').status).toBe('invalid');
  expect(textualAlternative(valid)).toEqual({ answer: digest('one'), cited: ['1', 'Fuente 2'] });
  for (const sources of [['1', 'Fuente 1'], ['6'], ['02'], [' 1'], ['Fuentes 2'], [true], ['1', 2]]) {
    expect(textualAlternative(JSON.stringify({ answer: 'One', sources }))).toBeUndefined();
  }
  expect(textualAlternative('{"answer":"","sources":["1"]}')).toBeUndefined();
  expect(textualAlternative('Not JSON')).toBeUndefined();
});
