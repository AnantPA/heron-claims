import { beforeEach, describe, expect, test } from 'vitest';
import { agentFor, makeOrg, makeUser, resetDb } from '../helpers.js';

describe('users and organisation settings', () => {
  beforeEach(resetDb);

  test('a handler cannot create users', async () => {
    const org = await makeOrg();
    const agent = await agentFor(await makeUser(org.id, 'handler'));
    const res = await agent
      .post('/api/users')
      .send({ email: 'x@test.local', name: 'X', role: 'handler', timezone: 'Europe/London', password: 'Password123!' });
    expect(res.status).toBe(403);
  });

  test('an admin creates a user with a timezone, and a duplicate email is a 409', async () => {
    const org = await makeOrg();
    const agent = await agentFor(await makeUser(org.id, 'admin'));
    const body = { email: 'new@test.local', name: 'New Adjuster', role: 'adjuster', timezone: 'Asia/Kolkata', password: 'Password123!' };
    const res = await agent.post('/api/users').send(body);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ email: 'new@test.local', role: 'adjuster', timezone: 'Asia/Kolkata', active: true });
    expect((await agent.post('/api/users').send(body)).status).toBe(409);
  });

  test('a user can change their own timezone but not to an invalid one', async () => {
    const org = await makeOrg();
    const agent = await agentFor(await makeUser(org.id, 'adjuster'));
    expect((await agent.patch('/api/me').send({ timezone: 'Not/AZone' })).status).toBe(400);
    const ok = await agent.patch('/api/me').send({ timezone: 'Australia/Sydney' });
    expect(ok.status).toBe(200);
    expect(ok.body.user.timezone).toBe('Australia/Sydney');
  });

  test('admins list only their own organisation users; the directory is open to every role', async () => {
    const orgA = await makeOrg();
    const orgB = await makeOrg();
    const admin = await makeUser(orgA.id, 'admin');
    await makeUser(orgA.id, 'adjuster');
    await makeUser(orgB.id, 'adjuster');
    const list = await (await agentFor(admin)).get('/api/users');
    expect(list.status).toBe(200);
    expect(list.body.items).toHaveLength(2);
    const handler = await makeUser(orgA.id, 'handler');
    const dir = await (await agentFor(handler)).get('/api/users/directory');
    expect(dir.status).toBe(200);
    expect(dir.body.items.map((u: any) => u.role).sort()).toEqual(['adjuster', 'admin', 'handler']);
    expect(dir.body.items[0].email).toBeUndefined();
  });

  test('deactivating a user ends their sessions; admins cannot deactivate themselves', async () => {
    const org = await makeOrg();
    const admin = await makeUser(org.id, 'admin');
    const handler = await makeUser(org.id, 'handler');
    const adminAgent = await agentFor(admin);
    const handlerAgent = await agentFor(handler);
    expect((await adminAgent.patch(`/api/users/${handler.id}`).send({ active: false })).status).toBe(200);
    expect((await handlerAgent.get('/api/me')).status).toBe(401);
    expect((await adminAgent.patch(`/api/users/${admin.id}`).send({ active: false })).status).toBe(422);
  });

  test('an admin updates organisation settings; a handler cannot', async () => {
    const org = await makeOrg();
    const admin = await agentFor(await makeUser(org.id, 'admin'));
    const res = await admin.patch('/api/org').send({ timezone: 'America/New_York', currency: 'USD', ackBusinessDays: 3 });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ timezone: 'America/New_York', currency: 'USD', ackBusinessDays: 3 });
    expect((await admin.patch('/api/org').send({ ackBusinessDays: 0 })).status).toBe(400);
    expect((await admin.patch('/api/org').send({ currency: 'XYZ' })).status).toBe(400);
    const handler = await agentFor(await makeUser(org.id, 'handler'));
    expect((await handler.patch('/api/org').send({ currency: 'EUR' })).status).toBe(403);
  });
});
