import { Counter, Gauge, Histogram, Registry, collectDefaultMetrics } from 'prom-client';
import { getDb } from '../db/db.js';

/** One registry per process (each API container and the worker are scraped separately). */
export const registry = new Registry();
collectDefaultMetrics({ register: registry });

export const httpRequests = new Counter({
  name: 'http_requests_total',
  help: 'HTTP requests handled, by method, route and status code.',
  labelNames: ['method', 'route', 'status'] as const,
  registers: [registry],
});

export const httpDuration = new Histogram({
  name: 'http_request_duration_seconds',
  help: 'HTTP request duration in seconds.',
  labelNames: ['method', 'route'] as const,
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
  registers: [registry],
});

export const jobsProcessed = new Counter({
  name: 'jobs_processed_total',
  help: 'Background jobs run, by type and outcome (done, retry, failed).',
  labelNames: ['type', 'outcome'] as const,
  registers: [registry],
});

export const jobDuration = new Histogram({
  name: 'job_duration_seconds',
  help: 'Background job run time in seconds.',
  labelNames: ['type'] as const,
  buckets: [0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 120],
  registers: [registry],
});

export const jobQueueDepth = new Gauge({
  name: 'jobs_queue_depth',
  help: 'Jobs in the queue, by type and status (queued, running, failed).',
  labelNames: ['type', 'status'] as const,
  registers: [registry],
});

export const claimExtractions = new Counter({
  name: 'claim_form_readings_total',
  help: 'Claim forms read, by result (completed, failed).',
  labelNames: ['result'] as const,
  registers: [registry],
});

export const webhookAttempts = new Counter({
  name: 'webhook_delivery_attempts_total',
  help: 'Webhook delivery attempts, by result (delivered, error).',
  labelNames: ['result'] as const,
  registers: [registry],
});

export function recordJobOutcome(type: string, outcome: string, ms: number): void {
  jobsProcessed.inc({ type, outcome });
  jobDuration.observe({ type }, ms / 1000);
}

/** Reads current queue depth from MySQL (called on scrape). */
export async function refreshQueueGauges(): Promise<void> {
  const rows = await getDb()
    .selectFrom('jobs')
    .select(['type', 'status', (eb) => eb.fn.countAll<number>().as('n')])
    .where('status', 'in', ['queued', 'running', 'failed'])
    .groupBy(['type', 'status'])
    .execute();
  jobQueueDepth.reset();
  for (const type of ['extract_claim', 'send_email', 'deliver_webhook', 'build_export']) {
    for (const status of ['queued', 'running', 'failed']) {
      const row = rows.find((r) => r.type === type && r.status === status);
      jobQueueDepth.set({ type, status }, Number(row?.n ?? 0));
    }
  }
}

export async function metricsText(): Promise<{ contentType: string; body: string }> {
  return { contentType: registry.contentType, body: await registry.metrics() };
}
