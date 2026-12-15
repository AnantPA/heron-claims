import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { getConfig } from '../../src/config.js';
import { getDb } from '../../src/db/db.js';
import { handleWebhookDelivery } from '../../src/jobs/handlers/webhook.js';
import { scanOverdue } from '../../src/jobs/overdueScan.js';
import { backoffMs, claimJobs, processJob, recoverStaleJobs } from '../../src/jobs/runner.js';
import type { JobHandlers } from '../../src/jobs/types.js';
import { hmacSha256Hex } from '../../src/lib/crypto.js';
import { sendMail } from '../../src/lib/mailer.js';
import { deferNewJobs, enqueueJob } from '../../src/services/jobs.js';
import { emailJobs, makeClaim, makeOrg, makeUser, resetDb } from '../helpers.js';

const T0 = new Date('2026-10-20T12:00:00Z');
const later = (ms: number) => new Date(T0.getTime() + ms);

const failingEmail: JobHandlers = {
  send_email: async () => {
    throw new Error('SMTP is down');
  },
};

describe('job runner', () => {
  beforeEach(resetDb);

  test('jobs queued while new jobs are deferred are not handed to a worker', async () => {
    deferNewJobs(new Date('2999-01-01T00:00:00Z'));
    try {
      await enqueueJob(getDb(), 'send_email', { to: [], subject: 'held', text: 't' });
    } finally {
      deferNewJobs(null);
    }
    expect(await claimJobs(10, 'w1', new Date())).toEqual([]);
    await enqueueJob(getDb(), 'send_email', { to: [], subject: 'due', text: 't' });
    expect(await claimJobs(10, 'w1', new Date())).toHaveLength(1);
  });

  test('backoff doubles from 10 seconds and is capped at an hour', () => {
    expect([1, 2, 3, 4].map(backoffMs)).toEqual([10_000, 20_000, 40_000, 80_000]);
    expect(backoffMs(20)).toBe(3_600_000);
  });

  test('a failing job is retried with backoff, then marked failed with the last error', async () => {
    const id = await enqueueJob(getDb(), 'send_email', { to: [], subject: 's', text: 't' }, T0);
    let now = T0;
    for (let attempt = 1; attempt <= 5; attempt++) {
      const [job] = await claimJobs(1, 'w1', now);
      expect(job, `attempt ${attempt}`).toMatchObject({ id, attempts: attempt, status: 'running', locked_by: 'w1' });
      await processJob(job, now, failingEmail);
      const row = await getDb().selectFrom('jobs').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
      expect(row.last_error).toContain('SMTP is down');
      if (attempt < 5) {
        expect(row.status).toBe('queued');
        expect(row.run_at.getTime()).toBe(now.getTime() + backoffMs(attempt));
        expect(await claimJobs(1, 'w1', now)).toEqual([]); // not due yet
        now = new Date(row.run_at.getTime() + 1);
      } else {
        expect(row.status).toBe('failed');
      }
    }
  });

  test('a successful job is done', async () => {
    const id = await enqueueJob(getDb(), 'send_email', { to: [], subject: 's', text: 't' }, T0);
    const [job] = await claimJobs(1, 'w1', T0);
    await processJob(job, T0, { send_email: async () => {} });
    expect(await getDb().selectFrom('jobs').select(['status', 'locked_by']).where('id', '=', id).executeTakeFirstOrThrow()).toEqual({ status: 'done', locked_by: null });
  });

  test('two workers claiming at the same time never get the same job', async () => {
    for (let i = 0; i < 20; i++) await enqueueJob(getDb(), 'send_email', { i }, T0);
    const [a, b] = await Promise.all([claimJobs(10, 'a', T0), claimJobs(10, 'b', T0)]);
    const ids = [...a, ...b].map((j) => j.id);
    expect(ids).toHaveLength(20);
    expect(new Set(ids).size).toBe(20);
  });

  test('a job left running by a crashed worker for over 5 minutes is queued again', async () => {
    const id = await enqueueJob(getDb(), 'send_email', {}, T0);
    await claimJobs(1, 'crashed', T0);
    expect(await recoverStaleJobs(later(4 * 60_000))).toBe(0);
    expect(await recoverStaleJobs(later(6 * 60_000))).toBe(1);
    expect(await getDb().selectFrom('jobs').select(['status', 'locked_by']).where('id', '=', id).executeTakeFirstOrThrow()).toEqual({ status: 'queued', locked_by: null });
  });
});

describe('overdue scan', () => {
  beforeEach(resetDb);

  test('emails every active Admin once per newly overdue claim; acknowledged and not-yet-due claims are never flagged', async () => {
    const org = await makeOrg();
    const admin1 = await makeUser(org.id, 'admin');
    const admin2 = await makeUser(org.id, 'admin');
    await makeUser(org.id, 'admin', { active: 0 });
    await makeUser(org.id, 'handler');
    const otherOrg = await makeOrg();
    await makeUser(otherOrg.id, 'admin');
    const deadline = new Date('2026-10-19T22:59:59.999Z');
    const overdue = await makeClaim(org.id, { ack_deadline_at: deadline });
    const acknowledged = await makeClaim(org.id, { ack_deadline_at: deadline, state: 'in_assessment', acknowledged_at: new Date('2026-10-19T10:00:00Z') });
    const notDue = await makeClaim(org.id, { ack_deadline_at: new Date('2026-10-26T23:59:59.999Z') });

    expect(await scanOverdue(T0)).toBe(1);
    const mails = await emailJobs();
    expect(mails.map((m) => m.to[0]).sort()).toEqual([admin1.email, admin2.email].sort());
    expect(mails[0].subject).toContain(overdue.reference);
    expect(mails[0].text).toContain('Mon 19 Oct 2026, 23:59');

    expect(await scanOverdue(later(60_000))).toBe(0);
    expect(await emailJobs()).toHaveLength(2);
    const rows = await getDb().selectFrom('claims').select(['id', 'overdue_notified_at']).execute();
    const flagged = new Map(rows.map((r) => [r.id, r.overdue_notified_at]));
    expect(flagged.get(overdue.id)).toEqual(T0);
    expect(flagged.get(acknowledged.id)).toBeNull();
    expect(flagged.get(notDue.id)).toBeNull();
    const audit = await getDb().selectFrom('audit_events').select(['action', 'actor_label']).where('claim_id', '=', overdue.id).execute();
    expect(audit).toEqual([{ action: 'claim.overdue', actor_label: 'System' }]);
  });
});

describe('email delivery', () => {
  test('sendMail delivers through SMTP (Mailpit)', async () => {
    const api = process.env.TEST_MAILPIT_API ?? `http://${getConfig().smtp.host}:8025`;
    const subject = `Test ${Date.now()}`;
    await sendMail({ to: [{ email: 'someone@heron.local', name: 'Some One' }], subject, text: 'Hello' });
    const res = await fetch(`${api}/api/v1/search?query=${encodeURIComponent(`subject:"${subject}"`)}`);
    const body = (await res.json()) as { messages: Array<{ Subject: string; To: Array<{ Address: string }> }> };
    expect(body.messages[0]).toMatchObject({ Subject: subject, To: [{ Address: 'someone@heron.local' }] });
  });
});

describe('webhook delivery', () => {
  let server: Server;
  let url: string;
  let status = 200;
  const received: Array<{ headers: IncomingMessage['headers']; body: string }> = [];

  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        received.push({ headers: req.headers, body });
        res.writeHead(status).end();
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));
  beforeEach(async () => {
    await resetDb();
    received.length = 0;
  });

  async function delivery() {
    const org = await makeOrg();
    const hook = await getDb()
      .insertInto('webhooks')
      .values({ org_id: org.id, url, events: JSON.stringify(['claim.approved']), secret: 'whsec_test' })
      .executeTakeFirstOrThrow();
    const payload = { id: 'evt-1', type: 'claim.approved', createdAt: T0.toISOString(), data: { claim: { id: 1 } } };
    const res = await getDb()
      .insertInto('webhook_deliveries')
      .values({ webhook_id: Number(hook.insertId), org_id: org.id, event_id: 'evt-1', event_type: 'claim.approved', payload: JSON.stringify(payload) })
      .executeTakeFirstOrThrow();
    return Number(res.insertId);
  }

  test('posts the event with a verifiable signature and records the delivery', async () => {
    status = 200;
    const id = await delivery();
    await handleWebhookDelivery({ deliveryId: id }, { attempt: 1, maxAttempts: 8, now: T0 });
    expect(received).toHaveLength(1);
    const { headers, body } = received[0];
    expect(JSON.parse(body)).toMatchObject({ id: 'evt-1', type: 'claim.approved' });
    expect(headers['heron-event']).toBe('claim.approved');
    const [, t, v1] = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(String(headers['heron-signature']))!;
    expect(Number(t)).toBe(Math.floor(T0.getTime() / 1000));
    expect(v1).toBe(hmacSha256Hex('whsec_test', `${t}.${body}`));
    expect(await getDb().selectFrom('webhook_deliveries').selectAll().where('id', '=', id).executeTakeFirstOrThrow()).toMatchObject({
      status: 'delivered',
      attempts: 1,
      last_status_code: 200,
      delivered_at: T0,
    });
  });

  test('a failing endpoint is retried; the last attempt marks the delivery failed', async () => {
    status = 500;
    const id = await delivery();
    await expect(handleWebhookDelivery({ deliveryId: id }, { attempt: 1, maxAttempts: 2, now: T0 })).rejects.toThrow(/500/);
    expect(await getDb().selectFrom('webhook_deliveries').selectAll().where('id', '=', id).executeTakeFirstOrThrow()).toMatchObject({
      status: 'pending',
      attempts: 1,
      last_status_code: 500,
    });
    await expect(handleWebhookDelivery({ deliveryId: id }, { attempt: 2, maxAttempts: 2, now: T0 })).rejects.toThrow(/500/);
    expect(await getDb().selectFrom('webhook_deliveries').selectAll().where('id', '=', id).executeTakeFirstOrThrow()).toMatchObject({
      status: 'failed',
      attempts: 2,
    });
  });
});
