import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { io as connect, type Socket } from 'socket.io-client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { attachRealtime } from '../../src/realtime/socket.js';
import { agentFor, makeClaim, makeOrg, makePolicy, makeUser, resetDb } from '../helpers.js';

/** Two Socket.IO servers sharing Redis, like api-1 and api-2. */
const servers: Array<{ http: Server; url: string; close: () => Promise<void> }> = [];
const clients: Socket[] = [];

beforeAll(async () => {
  for (let i = 0; i < 2; i++) {
    const http = createServer();
    const rt = await attachRealtime(http);
    await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
    servers.push({ http, url: `http://127.0.0.1:${(http.address() as AddressInfo).port}`, close: rt.close });
  }
});

afterAll(async () => {
  for (const s of servers) {
    await s.close();
    await new Promise<void>((r) => s.http.close(() => r()));
  }
});

afterEach(() => {
  for (const c of clients.splice(0)) c.disconnect();
});

async function cookieFor(user: { email: string }): Promise<string> {
  const agent = await agentFor(user);
  const res = await agent.get('/api/me');
  const jar = (agent as unknown as { jar: { getCookie: (n: string, o: unknown) => { value: string } | undefined } }).jar;
  const cookie = jar.getCookie('heron_session', { domain: '127.0.0.1', path: '/', secure: false, script: false });
  expect(res.status).toBe(200);
  return `heron_session=${cookie!.value}`;
}

function open(serverIndex: number, cookie?: string): Promise<Socket> {
  const socket = connect(servers[serverIndex].url, {
    transports: ['websocket'],
    extraHeaders: cookie ? { cookie } : {},
    reconnection: false,
    forceNew: true,
  });
  clients.push(socket);
  return new Promise((resolve, reject) => {
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', reject);
  });
}

function next<T>(socket: Socket, event: string, match: (p: T) => boolean = () => true, ms = 3000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`No ${event} within ${ms}ms`)), ms);
    const handler = (p: T) => {
      if (!match(p)) return;
      clearTimeout(timer);
      socket.off(event, handler);
      resolve(p);
    };
    socket.on(event, handler);
  });
}

const watch = (s: Socket, claimId: number) => s.timeout(3000).emitWithAck('claim:watch', { claimId }) as Promise<{ ok?: true; error?: string }>;

describe('live updates', () => {
  beforeEach(resetDb);

  test('a connection needs a signed-in session', async () => {
    await expect(open(0)).rejects.toThrow(/unauthorized/);
    await expect(open(0, 'heron_session=not-a-session')).rejects.toThrow(/unauthorized/);
  });

  test('an adjuster cannot watch a claim they cannot see', async () => {
    const org = await makeOrg();
    const adj = await makeUser(org.id, 'adjuster');
    const claim = await makeClaim(org.id);
    const foreign = await makeClaim((await makeOrg()).id);
    const s = await open(0, await cookieFor(adj));
    expect(await watch(s, claim.id)).toEqual({ error: 'not_found' });
    expect(await watch(s, foreign.id)).toEqual({ error: 'not_found' });
    expect(await watch(s, 0)).toEqual({ error: 'invalid_claim' });
  });

  test('presence lists everyone viewing the claim, across both servers, and updates when someone leaves', async () => {
    const org = await makeOrg();
    const handler = await makeUser(org.id, 'handler', { name: 'Hana Handler' });
    const admin = await makeUser(org.id, 'admin', { name: 'Ada Admin' });
    const claim = await makeClaim(org.id);
    const a = await open(0, await cookieFor(handler));
    const b = await open(1, await cookieFor(admin));
    expect(await watch(a, claim.id)).toEqual({ ok: true });
    const both = next<{ claimId: number; viewers: Array<{ id: number; name: string; role: string }> }>(a, 'presence', (p) => p.viewers.length === 2);
    expect(await watch(b, claim.id)).toEqual({ ok: true });
    const seen = await both;
    expect(seen.claimId).toBe(claim.id);
    expect(seen.viewers.map((v) => v.name).sort()).toEqual(['Ada Admin', 'Hana Handler']);
    expect(seen.viewers.find((v) => v.name === 'Ada Admin')).toEqual({ id: admin.id, name: 'Ada Admin', role: 'admin' });

    const alone = next<{ viewers: unknown[] }>(a, 'presence', (p) => p.viewers.length === 1);
    b.disconnect();
    expect((await alone).viewers).toEqual([{ id: handler.id, name: 'Hana Handler', role: 'handler' }]);
  });

  test('a change made through the API reaches list and detail viewers on the other server', async () => {
    const org = await makeOrg();
    const handler = await makeUser(org.id, 'handler', { name: 'Hana Handler' });
    const admin = await makeUser(org.id, 'admin');
    const policy = await makePolicy(org.id);
    const claim = await makeClaim(org.id, { policy_id: policy.id });
    const listViewer = await open(1, await cookieFor(admin));
    const detailViewer = await open(1, await cookieFor(admin));
    expect(await watch(detailViewer, claim.id)).toEqual({ ok: true });
    const otherOrgViewer = await open(0, await cookieFor(await makeUser((await makeOrg()).id, 'admin')));
    let leaked = false;
    otherOrgViewer.on('claims:changed', () => (leaked = true));

    const listEvent = next<{ claimId: number }>(listViewer, 'claims:changed', (p) => p.claimId === claim.id);
    const detailEvent = next<{ claimId: number; version: number; actorName: string }>(detailViewer, 'claim:changed');
    const h = await agentFor(handler);
    const res = await h.post(`/api/claims/${claim.id}/acknowledge`).send({ version: claim.version });
    expect(res.status).toBe(200);
    expect(await listEvent).toEqual({ claimId: claim.id });
    expect(await detailEvent).toEqual({ claimId: claim.id, version: res.body.version, actorName: 'Hana Handler' });
    await new Promise((r) => setTimeout(r, 200));
    expect(leaked).toBe(false);
  });
});
