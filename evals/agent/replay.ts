import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { report } from './score';

const fresh = process.argv[2] === '--fresh';
if (process.argv.length !== (fresh ? 3 : 2)) {
  throw new Error('Usage: node --import tsx evals/agent/replay.ts [--fresh]');
}

const directory = fresh ? 'evals/results/agent' : 'evals/agent';
const lines = readFileSync(directory + '/decisions.jsonl', 'utf8').trimEnd().split('\n');
const result = report(lines.map(line => JSON.parse(line)));
if (!fresh && !isDeepStrictEqual(result, JSON.parse(readFileSync('evals/agent/summary.json', 'utf8')))) {
  throw new Error('The saved scores or fingerprints differ from this replay');
}
console.log(JSON.stringify(result, null, 2));
