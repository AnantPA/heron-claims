import { beforeEach, describe, expect, test } from 'vitest';
import { getDb } from '../../src/db/db.js';
import { makeClaimPdf, makeImageOnlyPdf } from '../../src/scripts/pdfFixtures.js';
import { runExtraction } from '../../src/services/claims/extract.js';
import { agentFor, makeOrg, makeUser, resetDb, samplePdf } from '../helpers.js';

type Agent = Awaited<ReturnType<typeof agentFor>>;

async function upload(agent: Agent, file: Buffer = samplePdf('sample-1.pdf'), name = 'claim.pdf') {
  return agent.post('/api/claims').attach('file', file, { filename: name, contentType: 'application/pdf' });
}

async function uploadAndRead(agent: Agent, file?: Buffer) {
  const res = await upload(agent, file);
  expect(res.status).toBe(201);
  await runExtraction(res.body.id);
  return (await agent.get(`/api/claims/${res.body.id}`)).body;
}

describe('claim upload', () => {
  beforeEach(resetDb);

  test('forms for a US-dollar organisation read numeric dates month first', async () => {
    const org = await makeOrg({ timezone: 'America/New_York', currency: 'USD' });
    const h = await agentFor(await makeUser(org.id, 'handler'));
    const claim = await uploadAndRead(h, await makeClaimPdf(['Policy number: LI-5521007', 'Date of loss: 03/10/2026']));
    expect(claim.values.incidentDate).toBe('2026-03-10');
  });

  test('a non-PDF upload is rejected with 415', async () => {
    const org = await makeOrg();
    const h = await agentFor(await makeUser(org.id, 'handler'));
    const res = await h.post('/api/claims').attach('file', Buffer.from('just text'), { filename: 'x.txt', contentType: 'text/plain' });
    expect(res.status).toBe(415);
    const disguised = await h.post('/api/claims').attach('file', Buffer.from('not really a pdf'), { filename: 'x.pdf', contentType: 'application/pdf' });
    expect(disguised.status).toBe(415);
  });

  test('a file over 10 MB is rejected with 413', async () => {
    const org = await makeOrg();
    const h = await agentFor(await makeUser(org.id, 'handler'));
    const big = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(10 * 1024 * 1024 + 10, 32)]);
    expect((await upload(h, big)).status).toBe(413);
  });

  test('a request without a file is a 400', async () => {
    const org = await makeOrg();
    const h = await agentFor(await makeUser(org.id, 'handler'));
    expect((await h.post('/api/claims')).status).toBe(400);
  });

  test('adjusters cannot upload claim forms', async () => {
    const org = await makeOrg();
    const a = await agentFor(await makeUser(org.id, 'adjuster'));
    expect((await upload(a)).status).toBe(403);
  });

  test('upload creates a Reported claim with receipt time, deadline, a reading job and an audit entry', async () => {
    const org = await makeOrg({ ack_business_days: 5 });
    const h = await agentFor(await makeUser(org.id, 'handler'));
    const res = await upload(h);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ reference: 'CLM-000001', state: 'reported', processingStatus: 'pending', overdue: false });
    expect(Date.parse(res.body.receivedAt)).toBeGreaterThan(Date.now() - 60_000);
    expect(Date.parse(res.body.ackDeadlineAt)).toBeGreaterThan(Date.parse(res.body.receivedAt) + 5 * 86400_000);
    const job = await getDb().selectFrom('jobs').selectAll().where('type', '=', 'extract_claim').executeTakeFirstOrThrow();
    expect(job.payload).toMatchObject({ claimId: res.body.id });
    const audit = await getDb().selectFrom('audit_events').selectAll().where('claim_id', '=', res.body.id).execute();
    expect(audit.map((a) => a.action)).toContain('claim.created');
    expect((await upload(h)).body.reference).toBe('CLM-000002');
  });
});

describe('claim form reading', () => {
  beforeEach(resetDb);

  test('reading fills the values with confidence scores and suggests the matching policy', async () => {
    const org = await makeOrg();
    const h = await agentFor(await makeUser(org.id, 'handler'));
    const policy = await h.post('/api/policies').send({ policyNumber: 'HH-3318402', policyholderName: 'Helen Marsh', coverType: 'Home', excess: '100' });
    const claim = await uploadAndRead(h);
    expect(claim.processingStatus).toBe('completed');
    expect(claim.values).toMatchObject({
      policyNumber: 'HH-3318402',
      policyholderName: 'Helen Marsh',
      incidentDate: '2026-11-22',
      amountClaimed: '2145.00',
      lossType: 'Water damage',
    });
    expect(claim.extraction.policyNumber.confidence).toBeGreaterThanOrEqual(0.9);
    expect(claim.extraction.lossType).toMatchObject({ value: 'Water damage' });
    expect(claim.edited).toEqual([]);
    expect(claim.suggestedPolicy).toMatchObject({ id: policy.body.id });
    expect(claim.policy).toBeNull();
  });

  test('values cannot be edited while the form is still being read', async () => {
    const org = await makeOrg();
    const h = await agentFor(await makeUser(org.id, 'handler'));
    const res = await upload(h);
    const patch = await h.patch(`/api/claims/${res.body.id}`).send({ version: res.body.version, values: { amountClaimed: '10.00' } });
    expect(patch.status).toBe(409);
    expect(patch.body.error.code).toBe('processing_in_progress');
  });

  test('a PDF without text fails reading, lets the handler type values, and admins can see and retry it', async () => {
    const org = await makeOrg();
    const h = await agentFor(await makeUser(org.id, 'handler'));
    const admin = await agentFor(await makeUser(org.id, 'admin'));
    const claim = await uploadAndRead(h, await makeImageOnlyPdf());
    expect(claim.processingStatus).toBe('failed');
    expect(claim.processingError).toMatch(/no readable text/i);
    const patch = await h.patch(`/api/claims/${claim.id}`).send({ version: claim.version, values: { amountClaimed: '99.50', lossType: 'Fire' } });
    expect(patch.status).toBe(200);
    expect(patch.body.values).toMatchObject({ amountClaimed: '99.50', lossType: 'Fire' });
    expect((await h.get('/api/claims/processing-failures')).status).toBe(403);
    const failures = await admin.get('/api/claims/processing-failures');
    expect(failures.body.items.map((c: any) => c.id)).toEqual([claim.id]);
    const retry = await admin.post(`/api/claims/${claim.id}/retry-processing`);
    expect(retry.status).toBe(200);
    expect(retry.body.processingStatus).toBe('pending');
  });
});

describe('editing values', () => {
  beforeEach(resetDb);

  test('a stale version is refused with version_conflict and nothing is overwritten', async () => {
    const org = await makeOrg();
    const h1 = await agentFor(await makeUser(org.id, 'handler'));
    const h2 = await agentFor(await makeUser(org.id, 'handler'));
    const claim = await uploadAndRead(h1);
    const first = await h1.patch(`/api/claims/${claim.id}`).send({ version: claim.version, values: { policyholderName: 'Helen M. Marsh' } });
    expect(first.status).toBe(200);
    expect(first.body.version).toBe(claim.version + 1);
    const second = await h2.patch(`/api/claims/${claim.id}`).send({ version: claim.version, values: { policyholderName: 'Someone Else' } });
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('version_conflict');
    expect((await h1.get(`/api/claims/${claim.id}`)).body.values.policyholderName).toBe('Helen M. Marsh');
  });

  test('edits are audited field by field and marked as edited', async () => {
    const org = await makeOrg();
    const h = await agentFor(await makeUser(org.id, 'handler'));
    const claim = await uploadAndRead(h);
    const res = await h.patch(`/api/claims/${claim.id}`).send({ version: claim.version, values: { amountClaimed: '2000.00', lossType: 'Storm' } });
    expect(res.body.edited.sort()).toEqual(['amountClaimed', 'lossType']);
    const history = await h.get(`/api/claims/${claim.id}/history`);
    const edit = history.body.items.find((e: any) => e.action === 'claim.values_updated');
    expect(edit.details.changes).toMatchObject({ amountClaimed: { from: '2145.00', to: '2000.00' }, lossType: { from: 'Water damage', to: 'Storm' } });
  });

  test('linking a policy from another organisation is refused', async () => {
    const orgA = await makeOrg();
    const orgB = await makeOrg();
    const h = await agentFor(await makeUser(orgA.id, 'handler'));
    const other = await agentFor(await makeUser(orgB.id, 'handler'));
    const foreign = await other.post('/api/policies').send({ policyNumber: 'X-123456', policyholderName: 'X Y', coverType: 'Home', excess: '0' });
    const claim = await uploadAndRead(h);
    const res = await h.patch(`/api/claims/${claim.id}`).send({ version: claim.version, policyId: foreign.body.id });
    expect(res.status).toBe(404);
  });

  test('invalid values are rejected', async () => {
    const org = await makeOrg();
    const h = await agentFor(await makeUser(org.id, 'handler'));
    const claim = await uploadAndRead(h);
    const bad = await h.patch(`/api/claims/${claim.id}`).send({ version: claim.version, values: { lossType: 'Meteor' } });
    expect(bad.status).toBe(400);
    const badDate = await h.patch(`/api/claims/${claim.id}`).send({ version: claim.version, values: { incidentDate: '2026-02-31' } });
    expect(badDate.status).toBe(400);
  });
});

describe('claim list, detail and visibility', () => {
  beforeEach(resetDb);

  test('filters by state, type of loss, policy and received date range, sorts and pages', async () => {
    const org = await makeOrg();
    const h = await agentFor(await makeUser(org.id, 'handler'));
    const p = await h.post('/api/policies').send({ policyNumber: 'CT-4471209', policyholderName: 'Tom Whitaker', coverType: 'Contents', excess: '50' });
    const c1 = await uploadAndRead(h, samplePdf('sample-1.pdf'));
    const c2 = await uploadAndRead(h, samplePdf('sample-2.pdf'));
    const c3 = await uploadAndRead(h, samplePdf('sample-3.pdf'));
    await h.patch(`/api/claims/${c2.id}`).send({ version: c2.version, policyId: p.body.id });
    await getDb().updateTable('claims').set({ received_date: '2026-01-15' }).where('id', '=', c3.id).execute();

    const byLoss = await h.get('/api/claims?lossType=Theft');
    expect(byLoss.body.items.map((c: any) => c.id)).toEqual([c2.id]);
    const byPolicy = await h.get(`/api/claims?policyId=${p.body.id}`);
    expect(byPolicy.body.items.map((c: any) => c.id)).toEqual([c2.id]);
    const byDate = await h.get('/api/claims?receivedFrom=2026-01-01&receivedTo=2026-01-31');
    expect(byDate.body.items.map((c: any) => c.id)).toEqual([c3.id]);
    const byState = await h.get('/api/claims?state=reported,approved');
    expect(byState.body.total).toBe(3);
    const byAmount = await h.get('/api/claims?sort=amountClaimed&dir=asc');
    expect(byAmount.body.items.map((c: any) => c.id)).toEqual([c3.id, c2.id, c1.id]);
    const page2 = await h.get('/api/claims?sort=amountClaimed&dir=asc&page=2&pageSize=2');
    expect(page2.body).toMatchObject({ total: 3, page: 2, pageSize: 2 });
    expect(page2.body.items.map((c: any) => c.id)).toEqual([c1.id]);
    expect((await h.get('/api/claims?state=bogus')).status).toBe(400);
  });

  test('a Reported claim past its deadline is overdue', async () => {
    const org = await makeOrg();
    const h = await agentFor(await makeUser(org.id, 'handler'));
    const claim = await uploadAndRead(h);
    await getDb()
      .updateTable('claims')
      .set({ received_at: new Date('2026-01-05T10:00:00Z'), ack_deadline_at: new Date('2026-01-12T23:59:59.999Z') })
      .where('id', '=', claim.id)
      .execute();
    const list = await h.get('/api/claims');
    expect(list.body.items[0]).toMatchObject({ id: claim.id, overdue: true, ackDeadlineAt: '2026-01-12T23:59:59.999Z' });
    expect((await h.get(`/api/claims/${claim.id}`)).body.overdue).toBe(true);
  });

  test('another organisation gets 404 for the claim, its form and its history', async () => {
    const orgA = await makeOrg();
    const orgB = await makeOrg();
    const a = await agentFor(await makeUser(orgA.id, 'handler'));
    const b = await agentFor(await makeUser(orgB.id, 'admin'));
    const claim = await uploadAndRead(a);
    expect((await b.get(`/api/claims/${claim.id}`)).status).toBe(404);
    expect((await b.get(`/api/claims/${claim.id}/form`)).status).toBe(404);
    expect((await b.get(`/api/claims/${claim.id}/history`)).status).toBe(404);
    expect((await b.get('/api/claims')).body.total).toBe(0);
  });

  test('adjuster cannot see unassigned claim', async () => {
    const org = await makeOrg();
    const h = await agentFor(await makeUser(org.id, 'handler'));
    const adj = await agentFor(await makeUser(org.id, 'adjuster'));
    const claim = await uploadAndRead(h);
    expect((await adj.get('/api/claims')).body.total).toBe(0);
    expect((await adj.get(`/api/claims/${claim.id}`)).status).toBe(404);
    expect((await adj.get(`/api/claims/${claim.id}/form`)).status).toBe(404);
  });

  test('the original form can be downloaded', async () => {
    const org = await makeOrg();
    const h = await agentFor(await makeUser(org.id, 'handler'));
    const claim = await uploadAndRead(h);
    const res = await h.get(`/api/claims/${claim.id}/form`).buffer(true).parse((r, cb) => {
      const chunks: Buffer[] = [];
      r.on('data', (c: Buffer) => chunks.push(c));
      r.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect((res.body as Buffer).equals(samplePdf('sample-1.pdf'))).toBe(true);
  });
});
