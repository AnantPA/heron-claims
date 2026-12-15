import { beforeEach, describe, expect, test } from 'vitest';
import { getDb } from '../../src/db/db.js';
import { agentFor, makeOrg, makeUser, resetDb } from '../helpers.js';

const policy = {
  policyNumber: 'HH-4482190',
  policyholderName: 'Margaret Ellis',
  dateOfBirth: '1961-04-02',
  coverType: 'Home',
  excess: '250.00',
};

describe('policies', () => {
  beforeEach(resetDb);

  test('a handler can enter a date of birth but never sees it once saved', async () => {
    const org = await makeOrg();
    const handler = await agentFor(await makeUser(org.id, 'handler'));
    const created = await handler.post('/api/policies').send(policy);
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ policyNumber: 'HH-4482190', coverType: 'Home', excess: '250.00', hasDateOfBirth: true });
    expect(created.body.dateOfBirth).toBeUndefined();
    const got = await handler.get(`/api/policies/${created.body.id}`);
    expect(got.body.dateOfBirth).toBeUndefined();
    const list = await handler.get('/api/policies');
    expect(list.body.items[0].dateOfBirth).toBeUndefined();
    expect(JSON.stringify(list.body)).not.toContain('1961-04-02');
  });

  test('an admin can see the date of birth', async () => {
    const org = await makeOrg();
    const admin = await agentFor(await makeUser(org.id, 'admin'));
    const created = await admin.post('/api/policies').send(policy);
    expect((await admin.get(`/api/policies/${created.body.id}`)).body.dateOfBirth).toBe('1961-04-02');
  });

  test('the date of birth is encrypted at rest', async () => {
    const org = await makeOrg();
    const handler = await agentFor(await makeUser(org.id, 'handler'));
    const created = await handler.post('/api/policies').send(policy);
    const row = await getDb().selectFrom('policies').selectAll().where('id', '=', created.body.id).executeTakeFirstOrThrow();
    expect(row.dob_encrypted).toBeTruthy();
    expect(row.dob_encrypted).not.toContain('1961');
  });

  test('a handler can change the date of birth; the change is audited without the value', async () => {
    const org = await makeOrg();
    const handler = await agentFor(await makeUser(org.id, 'handler'));
    const created = await handler.post('/api/policies').send(policy);
    const res = await handler.patch(`/api/policies/${created.body.id}`).send({ dateOfBirth: '1962-05-03' });
    expect(res.status).toBe(200);
    expect(res.body.dateOfBirth).toBeUndefined();
    const events = await getDb().selectFrom('audit_events').selectAll().where('entity_type', '=', 'policy_dob').orderBy('id').execute();
    expect(events.map((e) => e.action)).toEqual(['dob_set', 'dob_changed']);
    expect(JSON.stringify(events)).not.toMatch(/196[12]-0/);
  });

  test('policy numbers are unique per organisation only', async () => {
    const orgA = await makeOrg();
    const orgB = await makeOrg();
    const a = await agentFor(await makeUser(orgA.id, 'handler'));
    const b = await agentFor(await makeUser(orgB.id, 'handler'));
    expect((await a.post('/api/policies').send(policy)).status).toBe(201);
    expect((await a.post('/api/policies').send(policy)).status).toBe(409);
    expect((await b.post('/api/policies').send(policy)).status).toBe(201);
  });

  test('another organisation cannot read a policy', async () => {
    const orgA = await makeOrg();
    const orgB = await makeOrg();
    const a = await agentFor(await makeUser(orgA.id, 'admin'));
    const b = await agentFor(await makeUser(orgB.id, 'admin'));
    const created = await a.post('/api/policies').send(policy);
    expect((await b.get(`/api/policies/${created.body.id}`)).status).toBe(404);
    expect((await b.patch(`/api/policies/${created.body.id}`).send({ excess: '1.00' })).status).toBe(404);
  });

  test('adjusters can search policies, to filter their claims, but cannot change them', async () => {
    const org = await makeOrg();
    const h = await agentFor(await makeUser(org.id, 'handler'));
    const created = await h.post('/api/policies').send(policy);
    const adjuster = await agentFor(await makeUser(org.id, 'adjuster'));
    const found = await adjuster.get('/api/policies').query({ q: policy.policyNumber });
    expect(found.status).toBe(200);
    expect(found.body.items.map((p: { id: number }) => p.id)).toEqual([created.body.id]);
    expect((await adjuster.post('/api/policies').send(policy)).status).toBe(403);
    expect((await adjuster.patch(`/api/policies/${created.body.id}`).send({ excess: '1.00' })).status).toBe(403);
  });

  test('invalid values are rejected', async () => {
    const org = await makeOrg();
    const h = await agentFor(await makeUser(org.id, 'handler'));
    expect((await h.post('/api/policies').send({ ...policy, excess: '-5' })).status).toBe(400);
    expect((await h.post('/api/policies').send({ ...policy, coverType: 'Car' })).status).toBe(400);
    expect((await h.post('/api/policies').send({ ...policy, dateOfBirth: '2999-01-01' })).status).toBe(400);
    expect((await h.post('/api/policies').send({ ...policy, dateOfBirth: '1990-02-30' })).status).toBe(400);
  });

  test('search by policy number or policyholder name', async () => {
    const org = await makeOrg();
    const h = await agentFor(await makeUser(org.id, 'handler'));
    await h.post('/api/policies').send(policy);
    await h.post('/api/policies').send({ ...policy, policyNumber: 'CT-1000001', policyholderName: 'Tom Whitaker', coverType: 'Contents' });
    expect((await h.get('/api/policies?q=CT-1')).body.items.map((p: any) => p.policyNumber)).toEqual(['CT-1000001']);
    expect((await h.get('/api/policies?q=margaret')).body.items.map((p: any) => p.policyNumber)).toEqual(['HH-4482190']);
    expect((await h.get('/api/policies')).body.total).toBe(2);
  });
});
