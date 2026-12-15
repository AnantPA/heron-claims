import { createServer } from 'node:http';
import { getConfig } from './config.js';
import { closeDb, getDb } from './db/db.js';
import { scanOverdue } from './jobs/overdueScan.js';
import { recoverStaleJobs, startJobRunner } from './jobs/runner.js';
import { getLogger } from './lib/logger.js';
import { closeMailer } from './lib/mailer.js';
import { metricsText, recordJobOutcome, refreshQueueGauges } from './lib/metrics.js';
import { closeRedis } from './lib/redis.js';
import './jobs/handlers/register.js';

const log = getLogger();
const config = getConfig();
const SCAN_EVERY_MS = 60_000;

// Health and Prometheus metrics for the worker (it serves no other HTTP).
const server = createServer(async (req, res) => {
  try {
    if (req.url === '/health') {
      await getDb().selectFrom('jobs').select('id').limit(1).execute();
      res.writeHead(200, { 'content-type': 'application/json' }).end('{"status":"ok"}');
    } else if (req.url === '/metrics') {
      await refreshQueueGauges();
      const { contentType, body } = await metricsText();
      res.writeHead(200, { 'content-type': contentType }).end(body);
    } else {
      res.writeHead(404).end();
    }
  } catch (err) {
    log.error({ err }, 'Worker health check failed');
    res.writeHead(503, { 'content-type': 'application/json' }).end('{"status":"unavailable"}');
  }
});
server.listen(config.workerMetricsPort);

const runner = startJobRunner({
  concurrency: config.workerConcurrency,
  pollMs: 500,
  onOutcome: (job, outcome, ms) => recordJobOutcome(job.type, outcome, ms),
});

/** Overdue scan and stale-job recovery once a minute; overlapping runs are skipped. */
let scanning = false;
async function periodic() {
  if (scanning) return;
  scanning = true;
  try {
    const recovered = await recoverStaleJobs();
    if (recovered) log.warn({ recovered }, 'Requeued jobs left running by a stopped worker');
    const overdue = await scanOverdue();
    if (overdue) log.info({ overdue }, 'Flagged overdue claims and emailed admins');
  } catch (err) {
    log.error({ err }, 'Periodic worker task failed');
  } finally {
    scanning = false;
  }
}
const timer = setInterval(periodic, SCAN_EVERY_MS);
void periodic();
log.info({ concurrency: config.workerConcurrency }, 'Worker started');

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  log.info({ signal }, 'Worker stopping: finishing jobs in progress');
  clearInterval(timer);
  await runner.stop();
  server.close();
  closeMailer();
  await Promise.allSettled([closeDb(), closeRedis()]);
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
