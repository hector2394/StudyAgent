import { beforeEach, describe, expect, it, vi } from 'vitest';
import { generateObject, generateText } from 'ai';
import { embedQuery } from '../embeddings';
import { buildSummaryPrompt } from '../prompts';
import { AI_CONFIG } from '../config';
import { createAgentTools, __toolsTestUtils, type AgentToolContext } from '../tools';
import type { ChunkResult } from '@/types';

vi.mock('@ai-sdk/openai', () => ({
  openai: vi.fn((model: string) => ({ model })),
}));

vi.mock('ai', () => ({
  generateObject: vi.fn(),
  generateText: vi.fn(),
  tool: vi.fn((definition: unknown) => definition),
}));

vi.mock('../embeddings', () => ({
  embedQuery: vi.fn(async () => [0.1, 0.2, 0.3]),
}));

const USER_ID = '22222222-2222-4222-8222-222222222222';
const DOCUMENT_ID = '33333333-3333-4333-8333-333333333333';
const OTHER_DOCUMENT_ID = '44444444-4444-4444-8444-444444444444';
const EXPECTED_SOURCES = [
  {
    chunk_id: '55555555-5555-4555-8555-555555555555',
    document_id: DOCUMENT_ID,
    document_title: 'Apuntes de prueba.pdf',
    page_number: null,
  },
];

function runTool<TArgs>(execute: unknown, args: TArgs) {
  return (execute as (args: TArgs, options: unknown) => Promise<unknown>)(args, {});
}

function createContext(options: {
  allowedDocumentIds?: string[];
  chunks?: ChunkResult[];
  count?: number | null;
  documentChunks?: Array<{
    id: string;
    document_id: string;
    content: string;
    chunk_index: number;
    page_number: number | null;
  }>;
  rpcError?: { message: string } | null;
  chunksError?: { message: string } | null;
} = {}) {
  const rpc = vi.fn(async () => ({
    data: options.chunks ?? [
      {
        id: '55555555-5555-4555-8555-555555555555',
        document_id: DOCUMENT_ID,
        content: 'Contenido relevante',
        chunk_index: 0,
        page_number: null,
        similarity: 0.82,
      },
    ],
    error: options.rpcError ?? null,
  }));

  const count: { count?: number | null } = {
    count: options.count === undefined ? options.documentChunks?.length ?? 2 : options.count,
  };
  const order = vi.fn(async () => ({
    ...count,
    data: options.documentChunks ?? [
      {
        id: '55555555-5555-4555-8555-555555555555',
        document_id: DOCUMENT_ID,
        content: 'Primera parte',
        chunk_index: 0,
        page_number: null,
      },
      {
        id: '66666666-6666-4666-8666-666666666666',
        document_id: DOCUMENT_ID,
        content: 'Segunda parte',
        chunk_index: 1,
        page_number: null,
      },
    ],
    error: options.chunksError ?? null,
  }));

  const abortSignal = vi.fn<(signal: AbortSignal) => { order: typeof order }>(() => ({ order }));
  const limit = vi.fn(() => ({ abortSignal }));
  const documentEq = vi.fn(() => ({ order, limit }));
  const pageEq = vi.fn(() => ({ order }));
  const inFilter = vi.fn(() => ({ eq: pageEq }));
  const select = vi.fn(() => ({ eq: documentEq, in: inFilter }));
  const from = vi.fn(() => ({ select }));

  const context: AgentToolContext = {
    userId: USER_ID,
    allowedDocumentIds: options.allowedDocumentIds ?? [DOCUMENT_ID],
    allowedDocuments: [
      {
        id: DOCUMENT_ID,
        title: 'Apuntes de prueba.pdf',
      },
    ],
    supabase: {
      rpc,
      from,
    },
  };

  return { context, rpc, from, select, documentEq, inFilter, pageEq, order, limit, abortSignal };
}

describe('agent tools', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(embedQuery).mockResolvedValue([0.1, 0.2, 0.3]);
    vi.mocked(generateObject).mockResolvedValue({
      object: {
        questions: [
          {
            question: 'Pregunta',
            options: ['A', 'B', 'C', 'D'],
            correct_index: 0,
            explanation: 'Porque si.',
          },
        ],
      },
    } as unknown as Awaited<ReturnType<typeof generateObject>>);
    vi.mocked(generateText).mockResolvedValue({
      text: 'Texto generado',
      finishReason: 'stop',
    } as Awaited<ReturnType<typeof generateText>>);
  });

  it('filtra documentos solicitados contra los permitidos', () => {
    expect(
      __toolsTestUtils.filterDocumentIds(
        [DOCUMENT_ID, OTHER_DOCUMENT_ID],
        [DOCUMENT_ID]
      )
    ).toEqual([DOCUMENT_ID]);
  });

  it('search_documents embedea la query y llama match_chunks con documentos permitidos', async () => {
    const { context, rpc } = createContext({ allowedDocumentIds: [DOCUMENT_ID] });

    const result = await __toolsTestUtils.searchDocuments(context, {
      query: 'tema',
      document_ids: [DOCUMENT_ID, OTHER_DOCUMENT_ID],
      top_k: 3,
    });

    expect(embedQuery).toHaveBeenCalledWith('tema');
    expect(rpc).toHaveBeenCalledWith('match_chunks', {
      query_embedding: '[0.1,0.2,0.3]',
      match_threshold: 0.5,
      match_count: 3,
      p_user_id: USER_ID,
      p_document_ids: [DOCUMENT_ID],
    });
    expect(result.chunks).toHaveLength(1);
  });

  it('ends a failed search span without passing the question or error to the tracer', async () => {
    const { context } = createContext({ rpcError: { message: 'test failure' } });
    const end = vi.fn();
    const startRetrieval = vi.fn(() => ({ end }));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const result = await __toolsTestUtils.searchDocuments({ ...context, startRetrieval }, {
        query: 'private-test-question',
      });
      expect(result.chunks).toHaveLength(0);
      expect(startRetrieval.mock.calls).toEqual([[]]);
      expect(end.mock.calls).toEqual([['error']]);
    } finally {
      log.mockRestore();
    }
  });

  it.each([
    ['pagina 2', true, 'error'],
    ['pagina 2', false, 'ok'],
    ['tema', true, 'error'],
    ['tema', false, 'ok'],
  ] as const)('reports read failures separately from empty results (%s, failed=%s)', async (query, failed, status) => {
    const { context } = createContext({
      chunks: [],
      documentChunks: [],
      chunksError: failed ? { message: 'read failed' } : null,
    });
    const end = vi.fn();
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const result = await __toolsTestUtils.searchDocuments(
        { ...context, startRetrieval: () => ({ end }) }, { query }
      );
      expect(result.chunks).toHaveLength(0);
      expect(result).not.toHaveProperty('failed');
      expect(end.mock.calls).toEqual([[status]]);
    } finally {
      log.mockRestore();
    }
  });

  it('keeps lexical results from the remaining documents if one read fails', async () => {
    const { context, order } = createContext({
      allowedDocumentIds: [OTHER_DOCUMENT_ID, DOCUMENT_ID],
      chunks: [],
    });
    order.mockResolvedValueOnce({ data: [], error: { message: 'read failed' } });
    const end = vi.fn();
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const result = await __toolsTestUtils.searchDocuments(
        { ...context, startRetrieval: () => ({ end }) }, { query: 'segunda' }
      );
      expect(result.sources).toMatchObject([{ document_id: DOCUMENT_ID }]);
      expect(end.mock.calls).toEqual([['error']]);
    } finally {
      log.mockRestore();
    }
  });

  it('search_documents no llama OpenAI si el filtro deja cero documentos', async () => {
    const { context, rpc } = createContext({ allowedDocumentIds: [DOCUMENT_ID] });

    const result = await __toolsTestUtils.searchDocuments(context, {
      query: 'tema',
      document_ids: [OTHER_DOCUMENT_ID],
    });

    expect(embedQuery).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
    expect(result).toEqual({
      chunks: [],
      sources: [],
      message: 'No hay documentos listos dentro del filtro solicitado.',
    });
  });

  it('search_documents carga chunks por pagina explicita sin embedding', async () => {
    const { context, rpc, from, inFilter, pageEq, order } = createContext({
      documentChunks: [
        {
          id: '77777777-7777-4777-8777-777777777777',
          document_id: DOCUMENT_ID,
          content: 'Contenido de la pagina siete',
          chunk_index: 6,
          page_number: 7,
        },
      ],
    });

    const result = await __toolsTestUtils.searchDocuments(context, {
      query: 'de que va la pagina 7 del pdf',
      top_k: 1,
    });

    expect(embedQuery).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
    expect(from).toHaveBeenCalledWith('chunks');
    expect(inFilter).toHaveBeenCalledWith('document_id', [DOCUMENT_ID]);
    expect(pageEq).toHaveBeenCalledWith('page_number', 7);
    expect(order).toHaveBeenCalledWith('chunk_index', { ascending: true });
    expect(result).toEqual({
      chunks: [
        {
          id: '77777777-7777-4777-8777-777777777777',
          document_id: DOCUMENT_ID,
          content: 'Contenido de la pagina siete',
          chunk_index: 6,
          page_number: 7,
          similarity: 1,
        },
      ],
      sources: [
        {
          chunk_id: '77777777-7777-4777-8777-777777777777',
          document_id: DOCUMENT_ID,
          document_title: 'Apuntes de prueba.pdf',
          page_number: 7,
        },
      ],
    });
  });

  it('search_documents usa fallback lexico generico si vector no recupera chunks', async () => {
    const { context, rpc, documentEq } = createContext({
      chunks: [],
      documentChunks: [
        {
          id: '88888888-8888-4888-8888-888888888888',
          document_id: DOCUMENT_ID,
          content: 'Principles of Computer Design and quantitative analysis',
          chunk_index: 24,
          page_number: 25,
        },
      ],
    });

    const result = await __toolsTestUtils.searchDocuments(context, {
      query: 'que sabes sobre computer design',
      top_k: 3,
    });

    expect(embedQuery).toHaveBeenCalledWith('que sabes sobre computer design');
    expect(rpc).toHaveBeenCalledWith('match_chunks', {
      query_embedding: '[0.1,0.2,0.3]',
      match_threshold: 0.5,
      match_count: 3,
      p_user_id: USER_ID,
      p_document_ids: [DOCUMENT_ID],
    });
    expect(documentEq).toHaveBeenCalledWith('document_id', DOCUMENT_ID);
    expect(result).toEqual({
      chunks: [
        {
          id: '88888888-8888-4888-8888-888888888888',
          document_id: DOCUMENT_ID,
          content: 'Principles of Computer Design and quantitative analysis',
          chunk_index: 24,
          page_number: 25,
          similarity: expect.any(Number),
        },
      ],
      sources: [
        {
          chunk_id: '88888888-8888-4888-8888-888888888888',
          document_id: DOCUMENT_ID,
          document_title: 'Apuntes de prueba.pdf',
          page_number: 25,
        },
      ],
      message: 'Resultados encontrados con busqueda lexica de respaldo.',
    });
  });

  it('generate_quiz usa RAG y generateObject', async () => {
    const { context } = createContext();
    const tools = createAgentTools(context);

    const result = await runTool(tools.generate_quiz.execute, {
      topic: 'tema',
      num_questions: 1,
    });

    expect(generateObject).toHaveBeenCalled();
    expect(result).toEqual({
      questions: [
        {
          question: 'Pregunta',
          options: ['A', 'B', 'C', 'D'],
          correct_index: 0,
          explanation: 'Porque si.',
        },
      ],
      sources: EXPECTED_SOURCES,
    });
  });

  it('generate_flashcards usa RAG y devuelve JSON tipado', async () => {
    vi.mocked(generateObject).mockResolvedValueOnce({
      object: {
        cards: [{ question: 'Q', answer: 'A' }],
      },
    } as unknown as Awaited<ReturnType<typeof generateObject>>);

    const { context } = createContext();
    const tools = createAgentTools(context);

    const result = await runTool(tools.generate_flashcards.execute, {
      topic: 'tema',
      num_cards: 1,
    });

    expect(generateObject).toHaveBeenCalled();
    expect(result).toEqual({
      cards: [{ question: 'Q', answer: 'A' }],
      sources: EXPECTED_SOURCES,
    });
  });

  it('generate_summary rechaza documentos no permitidos', async () => {
    const { context, from } = createContext({ allowedDocumentIds: [DOCUMENT_ID] });
    const tools = createAgentTools(context);

    const result = await runTool(tools.generate_summary.execute, {
      document_id: OTHER_DOCUMENT_ID,
      length: 'medium',
    });

    expect(from).not.toHaveBeenCalled();
    expect(generateText).not.toHaveBeenCalled();
    expect(result).toEqual({
      summary: '',
      sources: [],
      message: 'Documento no disponible o aun no esta listo.',
    });
  });

  it('refuses to summarize a row-limited response as the complete document', async () => {
    const { context } = createContext({ count: 3 });
    const result = await runTool(createAgentTools(context).generate_summary.execute, {
      document_id: DOCUMENT_ID,
      length: 'short',
    });

    expect(generateText).not.toHaveBeenCalled();
    expect(result).toEqual({ summary: '', sources: [], message: expect.any(String) });
  });

  it('rejects a document above the source budget before generation', async () => {
    const { context } = createContext({
      documentChunks: Array.from({ length: 48 }, (_, index) => ({
        id: crypto.randomUUID(),
        document_id: DOCUMENT_ID,
        content: 'Luz y sombra. '.repeat(165),
        chunk_index: index,
        page_number: index + 1,
      })),
    });
    const result = await runTool(createAgentTools(context).generate_summary.execute, {
      document_id: DOCUMENT_ID,
      length: 'long',
    });

    expect(vi.mocked(generateText).mock.calls.length).toBe(0);
    expect(result).toEqual({ summary: '', sources: [], message: expect.any(String) });
  });

  it.each([
    ['unknown total', { count: null }],
    ['database error', { chunksError: { message: 'confidential diagnostic' } }],
    ['no rows', { documentChunks: [] }],
  ] satisfies Array<[string, Parameters<typeof createContext>[0]]>)('rejects a summary read with %s', async (_label, options) => {
    const { context } = createContext(options);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const result = await runTool(createAgentTools(context).generate_summary.execute, {
        document_id: DOCUMENT_ID,
        length: 'short',
      });
      expect(result).toEqual({ summary: '', sources: [], message: expect.any(String) });
      expect(JSON.stringify(log.mock.calls)).not.toContain('confidential');
      expect(generateText).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });

  it.each([
    { document_id: OTHER_DOCUMENT_ID },
    { chunk_index: 1 },
    { content: '  ' },
    { page_number: 0 },
  ])('refuses invalid or mixed summary rows before generation', async override => {
    const { context } = createContext({
      documentChunks: [{
        id: crypto.randomUUID(), document_id: DOCUMENT_ID, content: 'texto',
        chunk_index: 0, page_number: 4, ...override,
      }],
    });
    const result = await runTool(createAgentTools(context).generate_summary.execute, {
      document_id: DOCUMENT_ID,
      length: 'medium',
    });
    expect(result).toMatchObject({ summary: '', sources: [] });
    expect(generateText).not.toHaveBeenCalled();
  });

  it('sources a hierarchical summary from stored pages, including unknown pages only once', async () => {
    const { context } = createContext({
      documentChunks: [1, 1, 2, null, null, 3, 5, 5].map((page, i) => ({
        id: crypto.randomUUID(), document_id: DOCUMENT_ID, chunk_index: i, page_number: page,
        content: `Sección ${i} ` + 'á'.repeat(1200),
      })),
    });
    const original = AI_CONFIG.summary.hierarchical;
    Object.assign(AI_CONFIG.summary, { hierarchical: true });
    try {
      const result = await runTool(createAgentTools(context).generate_summary.execute, {
        document_id: DOCUMENT_ID,
        length: 'long',
      });
      expect(result).toEqual({
        summary: 'Texto generado',
        sources: [1, 2, null, 3, 5].map(page_number => ({
          document_id: DOCUMENT_ID, document_title: 'Apuntes de prueba.pdf', page_number,
        })),
      });
      expect(generateText).toHaveBeenCalledTimes(3);
      const calls = vi.mocked(generateText).mock.calls;
      expect(calls[0][0].prompt).toContain('Sección 0');
      expect(calls[1][0].prompt).toContain('Sección 7');
      expect(calls[2][0].prompt).not.toContain('Sección');
      expect(new Set(calls.map(([call]) => call.abortSignal)).size).toBe(1);
    } finally {
      Object.assign(AI_CONFIG.summary, { hierarchical: original });
    }
  });

  it('generate_summary carga chunks ordenados por chunk_index', async () => {
    const { context, select, order, limit, abortSignal } = createContext();
    const tools = createAgentTools(context);

    const result = await runTool(tools.generate_summary.execute, {
      document_id: DOCUMENT_ID,
      length: 'short',
    });

    expect(result).toEqual({
      summary: 'Texto generado',
      sources: [{ document_id: DOCUMENT_ID, document_title: 'Apuntes de prueba.pdf', page_number: null }],
    });
    expect(select).toHaveBeenCalledWith(expect.any(String), { count: 'exact' });
    expect(limit).toHaveBeenCalledWith(96);
    expect(order).toHaveBeenCalledWith('chunk_index', { ascending: true });
    expect(generateText).toHaveBeenCalledTimes(1);
    expect(generateText).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: buildSummaryPrompt('Primera parte\n\nSegunda parte', 'short'),
        abortSignal: abortSignal.mock.calls[0][0],
        maxRetries: 0,
      })
    );
  });

  it('explain_concept usa RAG y generateText', async () => {
    const { context } = createContext();
    const tools = createAgentTools(context);

    const result = await runTool(tools.explain_concept.execute, {
      concept: 'concepto',
      level: 'beginner',
    });

    expect(embedQuery).toHaveBeenCalledWith('concepto');
    expect(generateText).toHaveBeenCalled();
    expect(result).toEqual({ explanation: 'Texto generado', sources: EXPECTED_SOURCES });
  });
});
