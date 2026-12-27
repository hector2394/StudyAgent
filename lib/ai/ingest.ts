import { z } from 'zod';
import { createAdminClient } from '@/lib/supabase/admin';
import { chunkPages, chunkText, type ExtractedPage } from './chunker';
import { embed } from './embeddings';
import { AI_CONFIG } from './config';

const documentSchema = z.object({
  id: z.string().uuid(),
  user_id: z.string().uuid(),
  storage_path: z.string().min(1),
});
type PreparedChunk = {
  content: string;
  page_number: number | null;
  embedding: string;
};

type QueryResult<T> = {
  data: T | null;
  error: { message: string } | null;
};

export type SupabaseIngestClient = {
  from(table: 'documents'): {
    select(columns: string): {
      eq(column: string, value: string): {
        maybeSingle(): PromiseLike<QueryResult<unknown>>;
      };
    };
  };
  storage: {
    from(bucket: 'documents'): {
      download(path: string): Promise<QueryResult<Blob>>;
    };
  };
};

type PdfParseResult = {
  text?: string;
  numpages?: number;
  pages?: ExtractedPage[];
};

export type IngestResult =
  | { ok: true; chunks: PreparedChunk[]; pageCount?: number }
  | { ok: false; error: string };

export type IngestDependencies = {
  supabase: SupabaseIngestClient;
  embedTexts: (texts: string[]) => Promise<number[][]>;
  parsePdf: (buffer: Buffer) => Promise<PdfParseResult>;
};

const documentIdSchema = z.string().uuid();
const MAX_ERROR_MESSAGE_LENGTH = 500;

function errorMessage(error: unknown) {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message.slice(0, MAX_ERROR_MESSAGE_LENGTH);
  }

  return 'Error desconocido durante la ingesta';
}

function serializeEmbedding(embedding: number[]) {
  return `[${embedding.join(',')}]`;
}

function isPdfPage(value: unknown): value is {
  getTextContent: (options: {
    normalizeWhitespace: boolean;
    disableCombineTextItems: boolean;
  }) => Promise<unknown>;
} {
  return (
    typeof value === 'object' &&
    value !== null &&
    'getTextContent' in value &&
    typeof value.getTextContent === 'function'
  );
}

const pageTextSchema = z.object({ items: z.array(z.unknown()) });
const coordinate = z.number().finite();
const textRunSchema = z.object({
  str: z.string().min(1),
  dir: z.string().optional().catch(undefined),
  width: coordinate.positive().optional().catch(undefined),
  transform: z.tuple([coordinate, coordinate, coordinate, coordinate, coordinate, coordinate])
    .optional().catch(undefined),
});
type TextRun = z.infer<typeof textRunSchema>;

function horizontalRun(run: TextRun) {
  if (run.dir !== 'ltr' || !run.width || !run.transform) return null;
  const [scale, b, c, height, x, y] = run.transform;
  if (b !== 0 || c !== 0 || scale <= 0 || height <= 0) return null;
  return { x, y, scale, height, end: x + run.width, text: run.str };
}

type HorizontalRun = NonNullable<ReturnType<typeof horizontalRun>>;

function continuesWord(a: HorizontalRun, b: HorizontalRun, margin: number, lastWord: string) {
  if (a.y !== b.y) {
    // Keep an explicit hyphen at a wrap. Require the next baseline to start
    // at the same margin, within a single line of text in the same scale.
    const lineStep = (a.y - b.y) / a.height;
    return /[\p{L}\p{N}]-$/u.test(lastWord) && /^[\p{L}\p{N}]/u.test(b.text)
      && b.x === margin && b.height === a.height && b.scale === a.scale
      && lineStep >= 0.8 && lineStep <= 1.8;
  }
  if (b.x <= a.x) return false;
  // PDF.js can split a word at a kerning adjustment. Allow a small overlap
  // or rounding gap, in units of the smaller horizontal font scale.
  const gap = (b.x - a.end) / Math.min(a.scale, b.scale);
  return gap >= -0.15 && gap <= 0.05;
}

function parsePageText(value: unknown): string {
  const page = pageTextSchema.safeParse(value);
  if (!page.success) {
    throw new Error('El extractor devolvio una pagina invalida');
  }

  const parts: string[] = [];
  let previous: HorizontalRun | null = null;
  let margin = 0;
  for (const item of page.data.items) {
    const parsed = textRunSchema.safeParse(item);
    if (!parsed.success) {
      previous = null;
      continue;
    }

    const run = horizontalRun(parsed.data);
    const text = parsed.data.str;
    const last = parts.at(-1) ?? '';
    if (previous && run && continuesWord(previous, run, margin, last)) {
      // The hyphen itself can be a separate run. Keep the reconstructed end
      // of the word available when deciding how to join the following line.
      parts[parts.length - 1] = last + text;
    } else {
      if (last && !/\s$/.test(last) && !/^\s/.test(text)) parts.push(' ');
      parts.push(text);
    }
    if (run && run.y !== previous?.y) margin = run.x;
    previous = run;
  }
  return parts.join('').trim();
}

async function loadPdfParse() {
  const pdfParse = (await import('pdf-parse')).default;
  return async (buffer: Buffer): Promise<PdfParseResult> => {
    const pages: ExtractedPage[] = [];
    const parsed = await pdfParse(buffer, {
      pagerender: async (pageData) => {
        if (!isPdfPage(pageData)) {
          throw new Error('El extractor devolvio una pagina invalida');
        }

        const text = parsePageText(
          await pageData.getTextContent({
            normalizeWhitespace: false,
            disableCombineTextItems: false,
          })
        );
        pages.push({ pageNumber: pages.length + 1, text });
        return text;
      },
    });

    return {
      text: parsed.text,
      numpages: parsed.numpages,
      pages,
    };
  };
}

// Prepare the full replacement without changing the queue, document or current chunks.
export async function runIngestDocument(
  documentId: string,
  deps: IngestDependencies
): Promise<IngestResult> {
  const parsedDocumentId = documentIdSchema.safeParse(documentId);
  if (!parsedDocumentId.success) {
    throw new Error('Id de documento invalido');
  }

  const { supabase } = deps;

  try {
    const { data, error: documentError } = await supabase
      .from('documents')
      .select('id, storage_path, user_id')
      .eq('id', parsedDocumentId.data)
      .maybeSingle();

    if (documentError) {
      throw new Error(`Error al cargar documento: ${documentError.message}`);
    }

    const parsed = documentSchema.safeParse(data);
    if (!parsed.success || parsed.data.id !== parsedDocumentId.data) {
      throw new Error('Documento no encontrado');
    }
    const document = parsed.data;
    if (document.storage_path !== `${document.user_id}/${document.id}.pdf`) {
      throw new Error('Ruta de documento invalida');
    }

    const { data: pdfBlob, error: downloadError } = await supabase.storage
      .from('documents')
      .download(document.storage_path);

    if (downloadError || !pdfBlob) {
      throw new Error(
        `Error al descargar PDF: ${downloadError?.message ?? 'archivo no encontrado'}`
      );
    }

    const pdfBuffer = Buffer.from(await pdfBlob.arrayBuffer());
    const parsedPdf = await deps.parsePdf(pdfBuffer);
    const text = parsedPdf.text?.trim() ?? '';

    if (text.length === 0) {
      throw new Error('El PDF no contiene texto extraible');
    }

    const chunks =
      parsedPdf.pages && parsedPdf.pages.length > 0
        ? chunkPages(parsedPdf.pages)
        : chunkText(text);
    if (chunks.length === 0) {
      throw new Error('No se pudieron generar chunks del PDF');
    }

    const embeddings = await deps.embedTexts(chunks.map((chunk) => chunk.content));
    if (embeddings.length !== chunks.length) {
      throw new Error('OpenAI devolvio un numero inesperado de embeddings');
    }
    if (embeddings.some((embedding) => embedding.length !== AI_CONFIG.embeddingDimensions)) {
      throw new Error('OpenAI devolvio embeddings con una dimension inesperada');
    }

    if (embeddings.some(vector => !vector.every(Number.isFinite))) {
      throw new Error('OpenAI devolvio embeddings con valores no finitos');
    }

    return {
      ok: true,
      pageCount: parsedPdf.numpages,
      chunks: chunks.map((chunk, index) => ({
        content: chunk.content,
        page_number: chunk.pageNumber ?? null,
        embedding: serializeEmbedding(embeddings[index]),
      })),
    };
  } catch (error) {
    console.error('[ai/ingest]', error);
    return { ok: false, error: errorMessage(error) };
  }
}

export async function ingestDocument(documentId: string): Promise<IngestResult> {
  const parsePdf = await loadPdfParse();

  return runIngestDocument(documentId, {
    supabase: createAdminClient() as unknown as SupabaseIngestClient,
    embedTexts: embed,
    parsePdf,
  });
}

export const __ingestTestUtils = {
  loadPdfParse,
  serializeEmbedding,
  errorMessage,
  parsePageText,
};
