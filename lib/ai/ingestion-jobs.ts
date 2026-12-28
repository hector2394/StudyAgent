import { z } from 'zod';
import { ingestDocument } from './ingest';
import { createAdminClient } from '@/lib/supabase/admin';
import { startRequestTrace } from '@/lib/observability/otlp';

const claimedJobSchema = z.object({
  id: z.string().uuid(),
  document_id: z.string().uuid(),
  user_id: z.string().uuid(),
  attempts: z.number().int().nonnegative(),
  max_attempts: z.number().int().positive(),
  terminal: z.boolean(),
}).refine(job => job.terminal || (job.attempts > 0 && job.attempts <= job.max_attempts));

const retryResultSchema = z.object({
  retry_scheduled: z.boolean(),
  attempts: z.number().int().positive(),
});

export type IngestionJobRun =
  | { processed: false }
  | {
      processed: true;
      documentId: string;
      status: 'completed' | 'retrying' | 'failed';
    };

function retryDelaySeconds(attempts: number) {
  return Math.min(15 * 60, 60 * 2 ** Math.max(0, attempts - 1));
}

async function recordIngestionTrace(
  requestId: string,
  userId: string,
  status: 'ok' | 'error',
  latencyMs: number,
  metadata: Record<string, string | number | boolean>,
  errorCode?: string
) {
  const supabase = createAdminClient();
  const { error } = await supabase.from('trace_events').insert({
    request_id: requestId,
    user_id: userId,
    stage: 'ingestion',
    status,
    latency_ms: latencyMs,
    metadata,
    error_code: errorCode ?? null,
  });

  if (error) {
    console.error('[ai/ingestion-jobs] trace', error);
  }
}

/**
 * Claims at most one job atomically. This function is intended for the
 * authenticated cron endpoint and can be safely invoked concurrently.
 */
export async function processNextIngestionJob(
  workerId: string
): Promise<IngestionJobRun> {
  const supabase = createAdminClient();
  const { data, error: claimError } = await supabase.rpc('claim_ingestion_attempt', {
    p_worker_id: workerId,
  });

  if (claimError) {
    console.error('[ai/ingestion-jobs] claim', claimError);
    throw new Error('No se pudo reclamar una ingesta');
  }

  const parsedJobs = z.array(claimedJobSchema).max(1).safeParse(data ?? []);
  if (!parsedJobs.success) {
    console.error('[ai/ingestion-jobs] invalid claimed job', parsedJobs.error);
    throw new Error('La cola de ingesta devolvio una respuesta invalida');
  }

  const job = parsedJobs.data[0];
  if (!job) {
    return { processed: false };
  }

  if (job.terminal) {
    return { processed: true, documentId: job.document_id, status: 'failed' };
  }

  const attempt = { p_job_id: job.id, p_attempt: job.attempts, p_worker_id: workerId };
  const startedAt = Date.now();
  const requestId = crypto.randomUUID();
  const trace = startRequestTrace('ingestion', requestId, startedAt);
  const document = trace?.child('document');
  const result = await ingestDocument(job.document_id);
  const { error: completeError } = result.ok
    ? await supabase.rpc('publish_ingestion_attempt', {
        ...attempt,
        p_chunks: result.chunks,
        p_page_count: result.pageCount,
      })
    : { error: null };
  const latencyMs = Date.now() - startedAt;
  document?.end(result.ok && !completeError ? 'ok' : 'error');

  if (result.ok) {
    if (completeError) {
      // A lost response can follow a commit. Never undo it with an unconditional retry.
      console.error('[ai/ingestion-jobs] complete', completeError.code);
      throw new Error('No se pudo completar la ingesta');
    }

    await recordIngestionTrace(requestId, job.user_id, 'ok', latencyMs, {
      job_id: job.id,
      document_id: job.document_id,
      attempt: job.attempts,
    });
    trace?.end('ok');
    return { processed: true, documentId: job.document_id, status: 'completed' };
  }

  const { data: retryData, error: retryError } = await supabase.rpc('retry_ingestion_attempt', {
    ...attempt,
    p_error: result.error,
    p_retry_delay_seconds: retryDelaySeconds(job.attempts),
  });

  if (retryError) {
    console.error('[ai/ingestion-jobs] retry', retryError);
    throw new Error('No se pudo reprogramar la ingesta');
  }

  const parsedRetry = z.array(retryResultSchema).length(1).safeParse(retryData ?? []);
  if (!parsedRetry.success || parsedRetry.data[0].attempts !== job.attempts) {
    console.error('[ai/ingestion-jobs] invalid retry response', parsedRetry.error);
    throw new Error('La cola de ingesta devolvio una respuesta invalida');
  }

  const retry = parsedRetry.data[0];
  const status = retry.retry_scheduled ? 'retrying' : 'failed';
  await recordIngestionTrace(
    requestId,
    job.user_id,
    'error',
    latencyMs,
    {
      job_id: job.id,
      document_id: job.document_id,
      attempt: retry.attempts,
      retry_scheduled: retry.retry_scheduled,
    },
    'ingestion_failed'
  );
  trace?.end('error');

  return { processed: true, documentId: job.document_id, status };
}
