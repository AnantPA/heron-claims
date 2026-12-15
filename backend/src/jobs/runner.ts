import { hostname } from 'node:os';
import { sql } from 'kysely';
import { getDb, withTransaction } from '../db/db.js';
import type { Job } from '../db/types.js';
import { getLogger } from '../lib/logger.js';
import { sendMail } from '../lib/mailer.js';
import { runExtraction } from '../services/claims/extract.js';
import { handleWebhookDelivery } from './handlers/webhook.js';
import { PermanentJobError, type JobHandler, type JobHandlers } from './types.js';

export type { JobHandlers } from './types.js';

const STALE_AFTER_MS = 5 * 60_000;

/** Wait before retry n (n = attempts made so far): 10s, 20s, 40s … capped at 1 hour. */
export function backoffMs(attempt: number): number {
  return Math.min(10_000 * 2 ** Math.max(0, attempt - 1), 3_600_000);
}

const handlers: JobHandlers = {
  extract_claim: (p: { claimId: number }, ctx) => runExtraction(p.claimId, { finalAttempt: ctx.attempt >= ctx.maxAttempts }),
  send_email: (p) => sendMail(p),
  deliver_webhook: (p: { deliveryId: number }, ctx) => handleWebhookDelivery(p, ctx),
};

/** Lets later modules (exports) add their handler without a circular import. */
export function registerJobHandler(type: keyof JobHandlers, handler: JobHandler): void {
  handlers[type] = handler;
}

/**
 * Takes up to `limit` due jobs for this worker. `SKIP LOCKED` means workers polling at the same
 * moment take different jobs instead of waiting for or double-running each other's.
 */
export async function claimJobs(limit: number, workerId: string, now: Date = new Date()): Promise<Job[]> {
  if (limit <= 0) return [];
  return withTransaction(async (trx) => {
    const due = await trx
      .selectFrom('jobs')
      .select('id')
      .where('status', '=', 'queued')
      .where('run_at', '<=', now)
      .orderBy('run_at')
      .orderBy('id')
      .limit(limit)
      .forUpdate()
      .skipLocked()
      .execute();
    if (!due.length) return [];
    const ids = due.map((j) => j.id);
    await trx
      .updateTable('jobs')
      .set({ status: 'running', locked_at: now, locked_by: workerId, attempts: sql`attempts + 1` })
      .where('id', 'in', ids)
      .execute();
    return trx.selectFrom('jobs').selectAll().where('id', 'in', ids).orderBy('id').execute();
  });
}

export type JobOutcome = 'done' | 'retry' | 'failed';

/** Runs a claimed job and records the outcome: done, queued again after a backoff, or failed. */
export async function processJob(job: Job, now?: Date, overrides: JobHandlers = {}): Promise<JobOutcome> {
  const at = () => now ?? new Date();
  const handler = overrides[job.type] ?? handlers[job.type];
  try {
    if (!handler) throw new PermanentJobError(`No handler for job type ${job.type}.`);
    await handler(job.payload, { jobId: job.id, attempt: job.attempts, maxAttempts: job.max_attempts, now: at() });
    await getDb()
      .updateTable('jobs')
      .set({ status: 'done', locked_at: null, locked_by: null, last_error: null })
      .where('id', '=', job.id)
      .execute();
    return 'done';
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const final = err instanceof PermanentJobError || job.attempts >= job.max_attempts;
    const finishedAt = at();
    await getDb()
      .updateTable('jobs')
      .set({
        status: final ? 'failed' : 'queued',
        locked_at: null,
        locked_by: null,
        last_error: message.slice(0, 2000),
        ...(final ? {} : { run_at: new Date(finishedAt.getTime() + backoffMs(job.attempts)) }),
      })
      .where('id', '=', job.id)
      .execute();
    getLogger().warn({ jobId: job.id, type: job.type, attempt: job.attempts, final, err: message }, final ? 'Job failed' : 'Job will be retried');
    return final ? 'failed' : 'retry';
  }
}

/** Jobs left "running" by a worker that died are queued again (or failed if out of attempts). */
export async function recoverStaleJobs(now: Date = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - STALE_AFTER_MS);
  const db = getDb();
  await db
    .updateTable('jobs')
    .set({ status: 'failed', locked_at: null, locked_by: null, last_error: 'The worker stopped while running this job.' })
    .where('status', '=', 'running')
    .where('locked_at', '<', cutoff)
    .whereRef('attempts', '>=', 'max_attempts')
    .execute();
  const res = await db
    .updateTable('jobs')
    .set({ status: 'queued', locked_at: null, locked_by: null, run_at: now })
    .where('status', '=', 'running')
    .where('locked_at', '<', cutoff)
    .executeTakeFirst();
  return Number(res.numUpdatedRows);
}

export interface WorkerOptions {
  concurrency: number;
  pollMs: number;
  workerId?: string;
  onOutcome?: (job: Job, outcome: JobOutcome, ms: number) => void;
}

/** Polls for jobs and runs up to `concurrency` at once until stopped. */
export function startJobRunner(opts: WorkerOptions): { stop: () => Promise<void> } {
  const workerId = opts.workerId ?? `${hostname()}:${process.pid}`;
  const inFlight = new Set<Promise<unknown>>();
  let stopping = false;
  let wake: (() => void) | undefined;
  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      const t = setTimeout(resolve, ms);
      wake = () => {
        clearTimeout(t);
        resolve();
      };
    });

  const loop = (async () => {
    while (!stopping) {
      let claimed: Job[] = [];
      try {
        claimed = await claimJobs(opts.concurrency - inFlight.size, workerId);
      } catch (err) {
        getLogger().error({ err }, 'Could not claim jobs');
      }
      for (const job of claimed) {
        const started = Date.now();
        const p = processJob(job)
          .then((outcome) => opts.onOutcome?.(job, outcome, Date.now() - started))
          .catch((err) => getLogger().error({ err, jobId: job.id }, 'Job bookkeeping failed'))
          .finally(() => inFlight.delete(p));
        inFlight.add(p);
      }
      if (stopping) break;
      if (inFlight.size >= opts.concurrency) await Promise.race(inFlight);
      else if (!claimed.length) await sleep(opts.pollMs);
    }
  })();

  return {
    async stop() {
      stopping = true;
      wake?.();
      await loop;
      await Promise.allSettled([...inFlight]);
    },
  };
}
