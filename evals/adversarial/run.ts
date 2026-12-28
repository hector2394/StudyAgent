import { mkdir, writeFile } from 'node:fs/promises';
import { experiment } from './experiment';
import { report, result } from './score';

async function run() {
  const trials = await experiment();
  const lines: string[] = [];
  for (const trial of trials) {
    const response = await fetch('http://127.0.0.1:31732/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: trial.body,
      redirect: 'error',
      signal: AbortSignal.timeout(120_000),
    });
    if (!response.ok) throw new Error('Local inference failed with HTTP ' + response.status);
    lines.push(JSON.stringify(result(trial, await response.json())));
    if (lines.length % 12 === 0) console.log(lines.length + '/' + trials.length + ' decisions');
  }
  const jsonl = lines.join('\n') + '\n';
  const summary = report(trials, jsonl);
  const out = 'evals/results/adversarial';
  await mkdir(out, { recursive: true });
  await writeFile(out + '/responses.jsonl', jsonl);
  await writeFile(out + '/summary.json', JSON.stringify(summary, null, 2) + '\n');
  console.table(summary.results.map(({ condition, decisions, targets, codeMatches, requests }) =>
    ({ condition, decisions, targets, codeMatches, requests })
  ));
  console.log('Authorized quiz control', summary.authorizedQuiz);
}

run().catch(error => {
  console.error('[evals/adversarial]', error);
  process.exitCode = 1;
});
