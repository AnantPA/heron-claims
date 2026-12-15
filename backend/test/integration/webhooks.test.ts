import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { getDb } from '../../src/db/db.js';
import { claimJobs, processJob } from '../../src/jobs/runner.js';
import { agentFor, makeClaim, makeOrg, makePolicy, makeUser, resetDb } from '../helpers.js';

type Agent = Awaited<ReturnType<typeof agentFor>>;

async function act(agent: Agent, id: number, action: string, body: Record<string, unknown> = {}) {
  const current = await agent.get(`/api/claims/${id}`);
  return agent.post(`/api/claims/${id}/${action}`).send({ version: current.body.version, ...body });
}

let server: Server;
let endpoint: string;
let answer = 200;
const hits: string[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      hits.push(body);
      res.writeHead(answer).end();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hooks`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

async function setup() {
  const org = await makeOrg();
  const admin = await makeUser(org.id, 'admin');
  return { org, admin, ad: await agentFor(admin) };
}

describe('webhook registration', () => {
  beforeEach(resetDb);

  test('Admins register, edit and remove webhooks with a signing secret; all audited', async () => {
    const s = await setup();
    const created = await s.ad.post('/api/webhooks').send({ url: endpoint, events: ['claim.approved', 'claim.status_changed'] });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ url: endpoint, events: ['claim.status_changed', 'claim.approved'], enabled: true });
    expect(created.body.secret).toMatch(/^whsec_[0-9A-Za-z]{32}$/);
    const edited = await s.ad.patch(`/api/webhooks/${created.body.id}`).send({ events: ['claim.payment_recorded'], enabled: false });
    expect(edited.body).toMatchObject({ events: ['claim.payment_recorded'], enabled: false });
    expect((await s.ad.get('/api/webhooks')).body.items).toHaveLength(1);
    expect((await s.ad.delete(`/api/webhooks/${created.body.id}`)).status).toBe(204);
    expect((await s.ad.get('/api/webhooks')).body.items).toHaveLength(0);
    const audit = await getDb().selectFrom('audit_events').select('action').where('entity_type', '=', 'webhook').orderBy('id').execute();
    expect(audit.map((a) => a.action)).toEqual(['webhook.created', 'webhook.updated', 'webhook.deleted']);
  });

  test('URLs must be http(s), events from the three supported; Admins only', async () => {
    const s = await setup();
    expect((await s.ad.post('/api/webhooks').send({ url: 'ftp://x', events: ['claim.approved'] })).status).toBe(400);
    expect((await s.ad.post('/api/webhooks').send({ url: endpoint, events: ['claim.deleted'] })).status).toBe(400);
    expect((await s.ad.post('/api/webhooks').send({ url: endpoint, events: [] })).status).toBe(400);
    const h = await agentFor(await makeUser(s.org.id, 'handler'));
    expect((await h.get('/api/webhooks')).status).toBe(403);
  });
});

describe('webhook events and the delivery log', () => {
  beforeEach(async () => {
    await resetDb();
    hits.length = 0;
    answer = 200;
  });

  test('a claim.approved subscriber hears about approvals but not denials', async () => {
    const s = await setup();
    const handler = await makeUser(s.org.id, 'handler');
    const adj = await makeUser(s.org.id, 'adjuster');
    const h = await agentFor(handler);
    const a = await agentFor(adj);
    const hook = await s.ad.post('/api/webhooks').send({ url: endpoint, events: ['claim.approved'] });
    const policy = await makePolicy(s.org.id);
    const toApprove = await makeClaim(s.org.id, { policy_id: policy.id });
    const toDeny = await makeClaim(s.org.id, { policy_id: policy.id });
    for (const c of [toApprove, toDeny]) await act(h, c.id, 'acknowledge');
    await act(a, toApprove.id, 'settlement-amount', { amount: '900' });
    expect((await act(a, toApprove.id, 'approve')).body.state).toBe('approved');
    expect((await act(a, toDeny.id, 'deny', { reason: 'No cover' })).body.state).toBe('denied');

    const log = await s.ad.get(`/api/webhooks/${hook.body.id}/deliveries`);
    expect(log.body.items).toHaveLength(1);
    expect(log.body.items[0]).toMatchObject({ eventType: 'claim.approved', status: 'pending', attempts: 0, claimId: toApprove.id });
  });

  test('a failing endpoint is retried, then marked failed; "send again" delivers it', async () => {
    const s = await setup();
    const hook = await s.ad.post('/api/webhooks').send({ url: endpoint, events: ['claim.payment_recorded'] });
    const claim = await makeClaim(s.org.id, { state: 'approved', amount_payable: '100.00' });
    await act(s.ad, claim.id, 'payments', { amount: '10', reference: 'R1', date: '2026-10-20' });

    answer = 500;
    let now = new Date();
    for (let attempt = 1; attempt <= 8; attempt++) {
      const [job] = await claimJobs(1, 'w', now);
      expect(job.type).toBe('deliver_webhook');
      expect(await processJob(job, now)).toBe(attempt < 8 ? 'retry' : 'failed');
      now = new Date(now.getTime() + 2 * 3_600_000);
    }
    let log = await s.ad.get(`/api/webhooks/${hook.body.id}/deliveries`);
    expect(log.body.items[0]).toMatchObject({ status: 'failed', attempts: 8, lastStatusCode: 500 });
    expect(log.body.items[0].lastError).toContain('500');
    expect(hits).toHaveLength(8);

    answer = 200;
    const resend = await s.ad.post(`/api/webhooks/${hook.body.id}/deliveries/${log.body.items[0].id}/resend`);
    expect(resend.status).toBe(200);
    expect(resend.body).toMatchObject({ status: 'pending' });
    expect((await s.ad.post(`/api/webhooks/${hook.body.id}/deliveries/${log.body.items[0].id}/resend`)).status).toBe(409);
    const [job] = await claimJobs(1, 'w', now);
    expect(await processJob(job, now)).toBe('done');
    log = await s.ad.get(`/api/webhooks/${hook.body.id}/deliveries`);
    expect(log.body.items[0]).toMatchObject({ status: 'delivered', attempts: 9, lastStatusCode: 200 });
    expect(JSON.parse(hits[8])).toMatchObject({ type: 'claim.payment_recorded', data: { payment: { reference: 'R1' } } });
  });
});

describe('webhook addresses on private networks', () => {
  beforeEach(async () => {
    await resetDb();
    hits.length = 0;
    answer = 200;
  });

  test('are refused when a webhook is added or changed, unless the host is allowed', async () => {
    const s = await setup();
    for (const url of ['http://10.1.2.3/hooks', 'http://169.254.169.254/latest/meta-data', 'http://localhost:3306/', 'http://[::1]/hooks', 'http://192.168.0.10/hooks']) {
      const res = await s.ad.post('/api/webhooks').send({ url, events: ['claim.approved'] });
      expect(res.status, url).toBe(422);
      expect(res.body.error.code, url).toBe('webhook_url_private');
    }
    // The test endpoint is on 127.0.0.1, which the test configuration allows.
    const ok = await s.ad.post('/api/webhooks').send({ url: endpoint, events: ['claim.approved'] });
    expect(ok.status).toBe(201);
    expect((await s.ad.patch(`/api/webhooks/${ok.body.id}`).send({ url: 'http://10.0.0.1/hooks' })).status).toBe(422);
  });

  test('are refused at delivery, so a name that now points inside gets nothing', async () => {
    const s = await setup();
    const hook = await s.ad.post('/api/webhooks').send({ url: endpoint, events: ['claim.payment_recorded'] });
    // As if the address had been re-pointed at a private one after it was checked.
    await getDb().updateTable('webhooks').set({ url: endpoint.replace('127.0.0.1', 'localhost') }).where('id', '=', hook.body.id).execute();
    const claim = await makeClaim(s.org.id, { state: 'approved', amount_payable: '100.00' });
    await act(s.ad, claim.id, 'payments', { amount: '10', reference: 'R1', date: '2026-10-20' });

    const now = new Date();
    const [job] = await claimJobs(1, 'w', now);
    expect(await processJob(job, now)).toBe('retry');
    const log = await s.ad.get(`/api/webhooks/${hook.body.id}/deliveries`);
    expect(log.body.items[0].lastError).toContain('private network');
    expect(log.body.items[0].lastStatusCode).toBeNull();
    expect(hits).toHaveLength(0);
  });
});
