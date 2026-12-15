import request from 'supertest';
import { beforeEach, describe, expect, test } from 'vitest';
import { PASSWORD, agentFor, makeOrg, makeUser, resetDb, testApp } from '../helpers.js';

describe('sign-in', () => {
  beforeEach(resetDb);

  test('wrong password is rejected with invalid_credentials', async () => {
    const org = await makeOrg();
    const user = await makeUser(org.id, 'handler');
    const res = await request(testApp()).post('/api/auth/login').send({ email: user.email, password: 'nope' });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('invalid_credentials');
  });

  test('successful login sets an httpOnly session cookie and /api/me returns the user with timezone', async () => {
    const org = await makeOrg();
    const user = await makeUser(org.id, 'adjuster', { timezone: 'America/New_York' });
    const res = await request(testApp()).post('/api/auth/login').send({ email: user.email.toUpperCase(), password: PASSWORD });
    expect(res.status).toBe(200);
    const cookie = String(res.headers['set-cookie']);
    expect(cookie).toMatch(/heron_session=/);
    expect(cookie).toMatch(/HttpOnly/i);
    const me = await request(testApp()).get('/api/me').set('Cookie', cookie);
    expect(me.status).toBe(200);
    expect(me.body.user).toMatchObject({ id: user.id, role: 'adjuster', timezone: 'America/New_York' });
    expect(me.body.organisation).toMatchObject({ id: org.id, currency: 'GBP' });
    expect(me.body.user.password_hash).toBeUndefined();
  });

  test('logout invalidates the session', async () => {
    const org = await makeOrg();
    const user = await makeUser(org.id, 'handler');
    const agent = await agentFor(user);
    expect((await agent.get('/api/me')).status).toBe(200);
    expect((await agent.post('/api/auth/logout')).status).toBe(204);
    expect((await agent.get('/api/me')).status).toBe(401);
  });

  test('a deactivated user cannot sign in', async () => {
    const org = await makeOrg();
    const user = await makeUser(org.id, 'handler', { active: 0 });
    const res = await request(testApp()).post('/api/auth/login').send({ email: user.email, password: PASSWORD });
    expect(res.status).toBe(401);
  });

  test('repeated failed logins are throttled with 429', async () => {
    const org = await makeOrg();
    const user = await makeUser(org.id, 'handler');
    for (let i = 0; i < 10; i++) {
      await request(testApp()).post('/api/auth/login').send({ email: user.email, password: 'wrong' });
    }
    const res = await request(testApp()).post('/api/auth/login').send({ email: user.email, password: PASSWORD });
    expect(res.status).toBe(429);
  });

  test('unauthenticated API calls get 401', async () => {
    expect((await request(testApp()).get('/api/me')).status).toBe(401);
  });
});
