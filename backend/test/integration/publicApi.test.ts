import request from 'supertest';
import { beforeEach, describe, expect, test } from 'vitest';
import { getDb } from '../../src/db/db.js';
import { agentFor, makeClaim, makeOrg, makePolicy, makeUser, resetDb, samplePdf, testApp } from '../helpers.js';

async function setup() {
  const org = await makeOrg({ timezone: 'Europe/London' });
  const admin = await makeUser(org.id, 'admin');
  const ad = await agentFor(admin);
  const newKey = async (name: string, access: 'read' | 'read_write') => {
    const res = await ad.post('/api/api-keys').send({ name, access });
    expect(res.status).toBe(201);
    return res.body as { key: string; apiKey: { id: number; prefix: string; name: string; access: string } };
  };
  return { org, admin, ad, newKey };
}

const api = () => request(testApp());
const bearer = (key: string) => ({ Authorization: `Bearer ${key}` });

describe('API keys (admin)', () => {
  beforeEach(resetDb);

  test('created keys are shown once, stored hashed, listed by prefix, revocable — and audited', async () => {
    const s = await setup();
    const { key, apiKey } = await s.newKey('Broker portal', 'read');
    expect(key).toMatch(/^hk_[0-9A-Za-z]{40}$/);
    expect(apiKey).toMatchObject({ name: 'Broker portal', access: 'read', prefix: key.slice(0, 10) });
    const row = await getDb().selectFrom('api_keys').selectAll().where('id', '=', apiKey.id).executeTakeFirstOrThrow();
    expect(row.key_hash).not.toContain(key);
    expect(row.key_hash).toHaveLength(64);
    const list = await s.ad.get('/api/api-keys');
    expect(list.body.items).toHaveLength(1);
    expect(JSON.stringify(list.body)).not.toContain(key);
    expect(list.body.items[0]).toMatchObject({ prefix: key.slice(0, 10), revokedAt: null, createdBy: { id: s.admin.id } });

    const revoked = await s.ad.post(`/api/api-keys/${apiKey.id}/revoke`);
    expect(revoked.status).toBe(200);
    expect(revoked.body.revokedAt).toBeTruthy();
    const audit = await getDb().selectFrom('audit_events').select(['action', 'entity_type']).where('entity_type', '=', 'api_key').orderBy('id').execute();
    expect(audit.map((a) => a.action)).toEqual(['api_key.created', 'api_key.revoked']);
  });

  test('only Admins manage keys', async () => {
    const s = await setup();
    const h = await agentFor(await makeUser(s.org.id, 'handler'));
    expect((await h.get('/api/api-keys')).status).toBe(403);
    expect((await h.post('/api/api-keys').send({ name: 'x', access: 'read' })).status).toBe(403);
  });
});

describe('public API authentication', () => {
  beforeEach(resetDb);

  test('no key, an unknown key or a revoked key gets 401', async () => {
    const s = await setup();
    expect((await api().get('/public/v1/claims')).status).toBe(401);
    expect((await api().get('/public/v1/claims').set(bearer('hk_' + 'x'.repeat(40)))).status).toBe(401);
    const { key, apiKey } = await s.newKey('k', 'read');
    expect((await api().get('/public/v1/claims').set(bearer(key))).status).toBe(200);
    expect((await api().get('/public/v1/claims').set('X-API-Key', key)).status).toBe(200);
    await s.ad.post(`/api/api-keys/${apiKey.id}/revoke`);
    const res = await api().get('/public/v1/claims').set(bearer(key));
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('invalid_api_key');
  });

  test('a read-only key cannot create claims or record payments', async () => {
    const s = await setup();
    const { key } = await s.newKey('ro', 'read');
    const claim = await makeClaim(s.org.id, { state: 'approved', amount_payable: '100.00' });
    const create = await api().post('/public/v1/claims').set(bearer(key)).attach('file', samplePdf('sample-1.pdf'), 'f.pdf');
    expect(create.status).toBe(403);
    expect(create.body.error.code).toBe('read_only_key');
    expect((await api().post(`/public/v1/claims/${claim.id}/payments`).set(bearer(key)).send({ amount: '1', payment_reference: 'r' })).status).toBe(403);
  });

  test('past the per-key rate limit the API answers 429 with Retry-After', async () => {
    const s = await setup();
    const { key } = await s.newKey('busy', 'read');
    const other = await s.newKey('quiet', 'read');
    let last;
    for (let i = 0; i < 120; i++) {
      last = await api().get('/public/v1/claims?limit=1').set(bearer(key));
      expect(last.status, `request ${i + 1}`).toBe(200);
    }
    expect(last!.headers['ratelimit-limit']).toBe('120');
    expect(last!.headers['ratelimit-remaining']).toBe('0');
    const limited = await api().get('/public/v1/claims?limit=1').set(bearer(key));
    expect(limited.status).toBe(429);
    expect(limited.body.error.code).toBe('rate_limited');
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    expect(Number(limited.headers['retry-after'])).toBeLessThanOrEqual(60);
    // Limits are per key.
    expect((await api().get('/public/v1/claims?limit=1').set(bearer(other.key))).status).toBe(200);
  });
});

describe('public API claims', () => {
  beforeEach(resetDb);

  test('lists claims changed since a time, filtered by state, with a cursor that walks every page once', async () => {
    const s = await setup();
    const { key } = await s.newKey('sync', 'read');
    const base = Date.parse('2026-10-01T00:00:00Z');
    const at = (minutes: number) => new Date(base + minutes * 60_000);
    const old = await makeClaim(s.org.id, { updated_at: at(0) });
    const expected: number[] = [];
    for (let i = 1; i <= 7; i++) expected.push((await makeClaim(s.org.id, { updated_at: at(i < 4 ? 10 : 10 + i) })).id);
    const approved = await makeClaim(s.org.id, { state: 'approved', updated_at: at(30) });
    const otherOrg = await makeOrg();
    await makeClaim(otherOrg.id, { updated_at: at(40) });

    const seen: number[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const q: string = `/public/v1/claims?state=reported&changed_since=${encodeURIComponent(at(5).toISOString())}&limit=2${cursor ? `&cursor=${cursor}` : ''}`;
      const res = await api().get(q).set(bearer(key));
      expect(res.status).toBe(200);
      seen.push(...res.body.data.map((c: { id: number }) => c.id));
      cursor = res.body.next_cursor;
      expect(res.body.has_more).toBe(cursor !== null);
      pages++;
    } while (cursor && pages < 10);
    expect(seen).toEqual(expected);
    expect(seen).not.toContain(old.id);
    expect(seen).not.toContain(approved.id);

    const all = await api().get('/public/v1/claims?limit=100').set(bearer(key));
    expect(all.body.data).toHaveLength(9);
    expect(all.body.data[0]).toMatchObject({ id: old.id, reference: old.reference, state: 'reported', amount_claimed: '1200.00' });
    expect((await api().get('/public/v1/claims?cursor=garbage').set(bearer(key))).status).toBe(400);
    expect((await api().get('/public/v1/claims?changed_since=yesterday').set(bearer(key))).status).toBe(400);
  });

  test('gets one claim with its payments; another organisation\'s claim is 404', async () => {
    const s = await setup();
    const { key } = await s.newKey('k', 'read');
    const policy = await makePolicy(s.org.id, { policy_number: 'HH-4482190' });
    const claim = await makeClaim(s.org.id, { policy_id: policy.id });
    const res = await api().get(`/public/v1/claims/${claim.id}`).set(bearer(key));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: claim.id, policy_number: 'HH-4482190', policy_linked: true, payments: [] });
    expect(JSON.stringify(res.body)).not.toMatch(/birth|dob/i);
    const foreign = await makeClaim((await makeOrg()).id);
    expect((await api().get(`/public/v1/claims/${foreign.id}`).set(bearer(key))).status).toBe(404);
  });

  test('a read-write key creates a claim from a PDF with an external reference; the audit shows the key', async () => {
    const s = await setup();
    const { key, apiKey } = await s.newKey('Broker system', 'read_write');
    const res = await api()
      .post('/public/v1/claims')
      .set(bearer(key))
      .field('external_reference', 'BRK-2026-0042')
      .attach('file', samplePdf('sample-1.pdf'), { filename: 'form.pdf', contentType: 'application/pdf' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ state: 'reported', external_reference: 'BRK-2026-0042', processing_status: 'pending' });
    const audit = await getDb().selectFrom('audit_events').selectAll().where('claim_id', '=', res.body.id).executeTakeFirstOrThrow();
    expect(audit).toMatchObject({ action: 'claim.created', actor_type: 'api_key', actor_api_key_id: apiKey.id });
    expect(audit.actor_label).toContain('Broker system');
    expect(audit.actor_label).toContain(apiKey.prefix);
    const detail = await s.ad.get(`/api/claims/${res.body.id}`);
    expect(detail.body.createdBy.label).toContain('Broker system');
    const notPdf = await api().post('/public/v1/claims').set(bearer(key)).attach('file', Buffer.from('hello'), { filename: 'x.txt', contentType: 'text/plain' });
    expect(notPdf.status).toBe(415);
  });

  test('a read-write key records payments on approved claims only', async () => {
    const s = await setup();
    const { key, apiKey } = await s.newKey('Payments', 'read_write');
    const approved = await makeClaim(s.org.id, { state: 'approved', settlement_amount: '500.00', amount_payable: '400.00' });
    const reported = await makeClaim(s.org.id);
    const ok = await api().post(`/public/v1/claims/${approved.id}/payments`).set(bearer(key)).send({ amount: '150.00', payment_reference: 'BACS-77' });
    expect(ok.status).toBe(201);
    expect(ok.body.payment).toMatchObject({ amount: '150.00', reference: 'BACS-77' });
    expect(ok.body.payment.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(ok.body.claim).toMatchObject({ state: 'partly_paid', amount_paid: '150.00' });
    const audit = await getDb().selectFrom('audit_events').selectAll().where('action', '=', 'payment.recorded').executeTakeFirstOrThrow();
    expect(audit).toMatchObject({ actor_type: 'api_key', actor_api_key_id: apiKey.id });
    const detail = await s.ad.get(`/api/claims/${approved.id}`);
    expect(detail.body.payments[0].recordedBy).toBe(`API key "Payments" (${apiKey.prefix}…)`);
    const tooMuch = await api().post(`/public/v1/claims/${approved.id}/payments`).set(bearer(key)).send({ amount: '300', payment_reference: 'BACS-78' });
    expect(tooMuch.status).toBe(422);
    const wrongState = await api().post(`/public/v1/claims/${reported.id}/payments`).set(bearer(key)).send({ amount: '1', payment_reference: 'X' });
    expect(wrongState.status).toBe(409);
    expect(wrongState.body.error.code).toBe('invalid_state');
    expect((await api().post(`/public/v1/claims/${approved.id}/payments`).set(bearer(key)).send({ amount: '-5', payment_reference: 'X' })).status).toBe(400);
  });
});

describe('OpenAPI description', () => {
  test('is published as YAML with a Swagger UI', async () => {
    const yaml = await api().get('/public/v1/openapi.yaml');
    expect(yaml.status).toBe(200);
    expect(yaml.headers['content-type']).toContain('yaml');
    expect(yaml.text).toMatch(/^openapi: 3\.1/m);
    for (const path of ['/claims:', '/claims/{id}:', '/claims/{id}/payments:']) expect(yaml.text).toContain(path);
    const docs = await api().get('/public/docs/');
    expect(docs.status).toBe(200);
    expect(docs.text).toContain('swagger');
  });
});
