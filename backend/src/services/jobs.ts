import type { DbOrTrx } from '../db/db.js';
import type { JobType } from '../db/types.js';

export const MAX_ATTEMPTS: Record<JobType, number> = {
  extract_claim: 3,
  send_email: 5,
  deliver_webhook: 8,
  build_export: 3,
};

let deferUntil: Date | null = null;

/**
 * While set, jobs queued without a run time of their own aren't due until `until`, so no worker
 * picks them up. The seed uses this to replay months of history without a running worker emailing
 * everyone about it; it deletes the held jobs when it's done.
 */
export function deferNewJobs(until: Date | null): void {
  deferUntil = until;
}

/**
 * Queues background work. Pass the transaction that makes the business change so the job exists
 * if and only if the change commits (no lost emails/webhooks, no jobs for rolled-back changes).
 */
export async function enqueueJob(db: DbOrTrx, type: JobType, payload: Record<string, unknown>, runAt?: Date): Promise<number> {
  const due = runAt ?? deferUntil;
  const res = await db
    .insertInto('jobs')
    .values({
      type,
      payload: JSON.stringify(payload),
      max_attempts: MAX_ATTEMPTS[type],
      ...(due ? { run_at: due } : {}),
    })
    .executeTakeFirstOrThrow();
  return Number(res.insertId);
}
