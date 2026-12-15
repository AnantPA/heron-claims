import { beforeEach, describe, expect, test } from 'vitest';
import { claimJobs, processJob } from '../../src/jobs/runner.js';
import '../../src/jobs/handlers/register.js';
import { agentFor, makeClaim, makeOrg, makeUser, resetDb } from '../helpers.js';

type Agent = Awaited<ReturnType<typeof agentFor>>;

async function runJobs() {
  for (;;) {
    const jobs = await claimJobs(10, 'test');
    if (!jobs.length) return;
    for (const job of jobs) expect(await processJob(job)).toBe('done');
  }
}

async function download(agent: Agent, id: number) {
  const res = await agent.get(`/api/exports/${id}/download`).buffer(true).parse((r, cb) => {
    let data = '';
    r.setEncoding('utf8');
    r.on('data', (c: string) => (data += c));
    r.on('end', () => cb(null, data));
  });
  return res;
}

function parseCsv(text: string): string[][] {
  return text
    .replace(/^\uFEFF/, '')
    .trim()
    .split('\r\n')
    .map((line) => line.split(','));
}

describe('CSV export', () => {
  beforeEach(resetDb);

  test('exports exactly the filtered list, in the background, and the file can be downloaded when ready', async () => {
    const org = await makeOrg();
    const handler = await makeUser(org.id, 'handler');
    const h = await agentFor(handler);
    const wanted = [];
    for (let i = 0; i < 3; i++) wanted.push(await makeClaim(org.id, { state: 'reported', loss_type: 'Fire' }));
    await makeClaim(org.id, { state: 'reported', loss_type: 'Theft' });
    await makeClaim(org.id, { state: 'approved', loss_type: 'Fire' });
    await makeClaim((await makeOrg()).id, { state: 'reported', loss_type: 'Fire' });

    const created = await h.post('/api/exports').send({ state: ['reported'], lossType: ['Fire'] });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ status: 'queued', rowCount: null });
    const early = await h.get(`/api/exports/${created.body.id}/download`);
    expect(early.status).toBe(409);
    expect(early.body.error.code).toBe('export_not_ready');

    await runJobs();
    const list = await h.get('/api/exports');
    expect(list.body.items[0]).toMatchObject({ id: created.body.id, status: 'ready', rowCount: 3 });

    const file = await download(h, created.body.id);
    expect(file.status).toBe(200);
    expect(file.headers['content-type']).toContain('text/csv');
    expect(file.headers['content-disposition']).toMatch(/attachment; filename="claims-.*\.csv"/);
    const rows = parseCsv(file.body as string);
    expect(rows[0].slice(0, 3)).toEqual(['Reference', 'State', 'Received at (Europe/London)']);
    expect(rows.slice(1).map((r) => r[0])).toEqual(wanted.map((c) => c.reference));
  });

  test('export respects visibility: an adjuster exports only the claims they can see', async () => {
    const org = await makeOrg();
    const adj = await makeUser(org.id, 'adjuster');
    const visible = await makeClaim(org.id, { state: 'in_assessment', approver_group: 'adjusters', approvals_required: 1 });
    await makeClaim(org.id, { state: 'in_assessment', approver_group: 'admins', approvals_required: 1 });
    await makeClaim(org.id, { state: 'reported' });
    const a = await agentFor(adj);
    const created = await a.post('/api/exports').send({});
    await runJobs();
    const rows = parseCsv((await download(a, created.body.id)).body as string);
    expect(rows.slice(1).map((r) => r[0])).toEqual([visible.reference]);
  });

  test('cells that would run as spreadsheet formulas are neutralised', async () => {
    const org = await makeOrg();
    const h = await agentFor(await makeUser(org.id, 'handler'));
    await makeClaim(org.id, { policyholder_name: '=HYPERLINK("http://evil","x")' });
    const created = await h.post('/api/exports').send({});
    await runJobs();
    const text = (await download(h, created.body.id)).body as string;
    expect(text).toContain('"\'=HYPERLINK(""http://evil"",""x"")"');
  });

  test("only the person who asked for an export can see or download it", async () => {
    const org = await makeOrg();
    const h1 = await agentFor(await makeUser(org.id, 'handler'));
    const h2 = await agentFor(await makeUser(org.id, 'handler'));
    const created = await h1.post('/api/exports').send({});
    await runJobs();
    expect((await h2.get(`/api/exports/${created.body.id}/download`)).status).toBe(404);
    expect((await h2.get('/api/exports')).body.items).toEqual([]);
  });

  test('invalid filters are refused', async () => {
    const org = await makeOrg();
    const h = await agentFor(await makeUser(org.id, 'handler'));
    expect((await h.post('/api/exports').send({ state: ['nonsense'] })).status).toBe(400);
  });
});
