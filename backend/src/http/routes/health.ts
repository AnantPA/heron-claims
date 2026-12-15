import { Router } from 'express';
import { sql } from 'kysely';
import { getDb } from '../../db/db.js';
import { getRedis } from '../../lib/redis.js';
import { checkS3 } from '../../lib/s3.js';

let draining = false;

/** Called on SIGTERM: readiness starts failing so the load balancer stops sending traffic. */
export function markDraining(): void {
  draining = true;
}

async function check(name: string, fn: () => Promise<unknown>, timeoutMs = 2000) {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      fn(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('timed out')), timeoutMs);
      }),
    ]);
    return { name, ok: true as const };
  } catch (err) {
    return { name, ok: false as const, error: err instanceof Error ? err.message : String(err) };
  } finally {
    clearTimeout(timer);
  }
}

export const healthRouter = Router();

// Liveness: the process is up and its event loop is responsive. No dependency checks, so a
// database outage does not make the orchestrator restart healthy API containers.
healthRouter.get('/live', (_req, res) => {
  res.json({ status: 'ok' });
});

// Readiness: this instance can serve traffic (database, Redis and storage reachable, not draining).
healthRouter.get('/ready', async (_req, res) => {
  if (draining) {
    res.status(503).json({ status: 'draining' });
    return;
  }
  const checks = await Promise.all([
    check('mysql', () => sql`SELECT 1`.execute(getDb())),
    check('redis', () => getRedis().ping()),
    check('storage', () => checkS3()),
  ]);
  const ok = checks.every((c) => c.ok);
  res.status(ok ? 200 : 503).json({ status: ok ? 'ready' : 'not_ready', checks });
});
