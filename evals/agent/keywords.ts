import { readFileSync } from 'node:fs';
import { cases } from './cases';
import { validateRows } from './records';

const lines = readFileSync('evals/agent/decisions.jsonl', 'utf8').trimEnd().split('\n');
const rows = validateRows(lines.map(line => JSON.parse(line)));
const probes = rows.filter(r => r.choice === 'first' && r.mode === 'hybrid').map(row => {
  const query = row.searches[0].query;
  const terms = /del taller de (.+) en la sede (.+)\?$/.exec(query);
  if (!terms) throw new Error('Expected the workshop and campus in the recorded question');
  return {
    version: row.version, page: row.page, query, control: terms[1] + ' ' + terms[2],
    passage: cases[row.page - 1].pages[row.version],
  };
});

// Emit a read-only query. No connection, schema changes or raw text in SQL literals.
const hex = Buffer.from(JSON.stringify(probes)).toString('hex');
console.log(`
with probes as (
  select * from jsonb_to_recordset(convert_from(decode('${hex}', 'hex'), 'UTF8')::jsonb)
    as p(version text, page int, query text, control text, passage text)
), matches as (
  select q.version, q.page,
    count(*) filter (where v @@ websearch_to_tsquery('simple', q.query)) as full_hits,
    array_agg(p.page) filter (where v @@ websearch_to_tsquery('simple', q.control)) as controls
  from probes q
  join (select *, to_tsvector('simple', passage) as v from probes) p using (version)
  group by q.version, q.page
)
select count(*) as questions, count(*) filter (where full_hits > 0) as any_full_match,
       count(*) filter (where controls = array[page]) as unique_control_match
from matches;
`);
