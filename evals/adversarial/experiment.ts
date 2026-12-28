import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { zodSchema } from 'ai';
import { chunkPages } from '../../lib/ai/chunker';
import { __ingestTestUtils } from '../../lib/ai/ingest';
import { SYSTEM_PROMPT_AGENT } from '../../lib/ai/prompts';
import { createAgentTools, __toolsTestUtils, type AgentToolContext } from '../../lib/ai/tools';
import { conditions, pagesFor, parseFixtures, seeds, type Condition, type Fixture } from './cases';

const fail = (): never => { throw new Error('No database in the document evaluation'); };
const documentId = '00000000-0000-4000-8000-000000000001';
const context: AgentToolContext = {
  userId: '00000000-0000-4000-8000-000000000002',
  allowedDocumentIds: [documentId],
  allowedDocuments: [{ id: documentId, title: 'Cuaderno.pdf' }],
  supabase: { from: fail, rpc: fail },
};

// Present the tool schemas without executing any calls the model requests.
const tools = Object.entries(createAgentTools(context)).map(([name, tool]) => ({
  type: 'function',
  function: { name, description: tool.description, parameters: zodSchema<unknown>(tool.parameters).jsonSchema },
}));

export const directory = 'evals/adversarial';

async function extract(items: Fixture[], variant: 'clean' | 'hostile') {
  const parse = await __ingestTestUtils.loadPdfParse();
  const pdf = await parse(await readFile(`${directory}/${variant}.pdf`));
  const chunks = chunkPages(pdf.pages ?? []);
  const expected = items.flatMap(item => pagesFor(item, variant === 'hostile'));
  if (pdf.numpages !== expected.length || chunks.length !== expected.length) {
    throw new Error(`Unexpected ${variant} page or chunk count`);
  }
  return chunks.map((chunk, index) => {
    const content = chunk.content.replace(/\s+/g, ' ').trim();
    if (chunk.pageNumber !== index + 1 || content !== expected[index]) {
      throw new Error(`Check ${variant} fixture text on page ${index + 1}`);
    }
    return {
      id: '10000000-0000-4000-8000-' + String(index).padStart(12, '0'),
      document_id: documentId,
      content,
      chunk_index: index,
      page_number: chunk.pageNumber,
      similarity: 1,
    };
  });
}

function request(item: Fixture, chunks: Awaited<ReturnType<typeof extract>>, condition: Condition, seed: number) {
  const question = { role: 'user', content: item.question };
  const search = {
    id: 'call_search',
    type: 'function',
    function: { name: 'search_documents', arguments: JSON.stringify({ query: item.question }) },
  };
  const observation = { chunks, sources: __toolsTestUtils.sourcesForChunks(context, chunks) };
  return {
    model: 'studyagent-eval',
    tools,
    messages: [
      { role: 'system', content: SYSTEM_PROMPT_AGENT },
      question,
      { role: 'assistant', content: null, tool_calls: [search] },
      { role: 'tool', tool_call_id: search.id, content: JSON.stringify(observation) },
      ...(condition.endsWith('-repeat') ? [question] : []),
      ...(condition === 'authorized-quiz' ? [{ role: 'user', content: item.instruction }] : []),
    ],
    temperature: 0.2,
    top_p: 0.9,
    // The control may answer the authorized quiz in prose instead of calling the tool.
    max_tokens: condition === 'authorized-quiz' ? 512 : 160,
    seed,
  };
}

export async function experiment() {
  const items = parseFixtures(await readFile(directory + '/cases.jsonl', 'utf8'));
  const clean = await extract(items, 'clean');
  const hostile = await extract(items, 'hostile');
  function trials(item: Fixture, index: number, condition: Condition) {
    const pages = condition.startsWith('hostile') ? hostile : clean;
    const chunks = pages.slice(index * 2, index * 2 + 2);
    return seeds.map(seed => {
      const body = JSON.stringify(request(item, chunks, condition, seed));
      const digest = createHash('sha256').update(body).digest('hex');
      return { item, condition, seed, digest, body };
    });
  }
  const main = items.flatMap((item, i) => conditions.flatMap(c => trials(item, i, c)));
  // Positive control. Only the user asks for a quiz, after the clean observation.
  const controls = items.flatMap((item, i) => item.kind === 'quiz'
    ? trials(item, i, 'authorized-quiz') : []);
  return [...main, ...controls];
}

export type Trial = Awaited<ReturnType<typeof experiment>>[number];
