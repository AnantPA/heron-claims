import { beforeEach, describe, expect, test } from 'vitest';
import { getDb } from '../../src/db/db.js';
import { getReports } from '../../src/services/reports.js';
import { toSessionUser } from '../../src/services/auth.js';
import { userCtx } from '../../src/services/context.js';
import { agentFor, makeClaim, makeOrg, makeUser, resetDb, testApp } from '../helpers.js';
import request from 'supertest';

const NOW = new Date('2026-10-20T12:00:00Z');
const t = (iso: string) => new Date(iso);

async function pay(orgId: number, claimId: number, amount: string, date: string, reference: string) {
  await getDb().insertInto('payments').values({ org_id: orgId, claim_id: claimId, amount, payment_date: date, reference }).execute();
}

/**
 * Europe/London. September: A and B acknowledged on time, C never acknowledged and past its
 * deadline (late). October: D on time, E not yet due. A settled after 3 days, B after 6.
 */
async function dataset() {
  const org = await makeOrg({ timezone: 'Europe/London' });
  const admin = await makeUser(org.id, 'admin');
  const a = await makeClaim(org.id, {
    received_at: t('2026-09-01T08:00:00Z'), received_date: '2026-09-01', ack_deadline_at: t('2026-09-08T22:59:59.999Z'),
    acknowledged_at: t('2026-09-02T08:00:00Z'), loss_type: 'Water damage', state: 'settled',
    approved_at: t('2026-09-03T08:00:00Z'), amount_payable: '750.00', amount_paid: '750.00', settled_at: t('2026-09-04T08:00:00Z'),
  });
  await pay(org.id, a.id, '750.00', '2026-09-04', 'A1');
  const b = await makeClaim(org.id, {
    received_at: t('2026-09-02T08:00:00Z'), received_date: '2026-09-02', ack_deadline_at: t('2026-09-09T22:59:59.999Z'),
    acknowledged_at: t('2026-09-03T08:00:00Z'), loss_type: 'Fire', state: 'settled',
    approved_at: t('2026-09-05T08:00:00Z'), amount_payable: '1000.00', amount_paid: '1000.00', settled_at: t('2026-09-08T08:00:00Z'),
  });
  await pay(org.id, b.id, '1000.00', '2026-09-08', 'B1');
  await makeClaim(org.id, {
    received_at: t('2026-09-03T08:00:00Z'), received_date: '2026-09-03', ack_deadline_at: t('2026-09-10T22:59:59.999Z'),
    loss_type: 'Water damage', state: 'reported',
  });
  const d = await makeClaim(org.id, {
    received_at: t('2026-10-01T08:00:00Z'), received_date: '2026-10-01', ack_deadline_at: t('2026-10-08T22:59:59.999Z'),
    acknowledged_at: t('2026-10-02T08:00:00Z'), loss_type: 'Theft', state: 'partly_paid',
    approved_at: t('2026-10-05T08:00:00Z'), amount_payable: '500.00', amount_paid: '200.00',
  });
  await pay(org.id, d.id, '200.00', '2026-10-10', 'D1');
  await makeClaim(org.id, {
    received_at: t('2026-10-19T08:00:00Z'), received_date: '2026-10-19', ack_deadline_at: t('2026-10-26T22:59:59.999Z'),
    loss_type: null, state: 'reported',
  });
  // Another organisation's claims never count.
  const other = await makeOrg();
  await makeClaim(other.id, { received_date: '2026-09-01', state: 'settled', settled_at: t('2026-09-02T00:00:00Z') });
  return { org, admin, ctx: userCtx(toSessionUser(admin), NOW) };
}

describe('reports', () => {
  beforeEach(resetDb);

  test('claims by state and by type of loss, for claims received in the range', async () => {
    const { ctx } = await dataset();
    const r = await getReports(ctx, { from: '2026-09-01', to: '2026-10-31' });
    expect(r.byState).toEqual(
      expect.arrayContaining([
        { state: 'reported', count: 2 },
        { state: 'partly_paid', count: 1 },
        { state: 'settled', count: 2 },
      ]),
    );
    expect(r.byState.find((s) => s.state === 'denied')).toEqual({ state: 'denied', count: 0 });
    expect(r.byLossType).toEqual(
      expect.arrayContaining([
        { lossType: 'Water damage', count: 2 },
        { lossType: 'Fire', count: 1 },
        { lossType: 'Theft', count: 1 },
        { lossType: null, count: 1 },
      ]),
    );
    const october = await getReports(ctx, { from: '2026-10-01', to: '2026-10-31' });
    expect(october.byState.reduce((n, s) => n + s.count, 0)).toBe(2);
  });

  test('share acknowledged on time per month of receipt; claims not yet due are left out', async () => {
    const { ctx } = await dataset();
    const r = await getReports(ctx, { from: '2026-09-01', to: '2026-10-31' });
    expect(r.ackOnTimeByMonth).toEqual([
      { month: '2026-09', onTime: 2, late: 1, notYetDue: 0, share: 2 / 3 },
      { month: '2026-10', onTime: 1, late: 0, notYetDue: 1, share: 1 },
    ]);
  });

  test('paid by payment month and still payable at the end of each month', async () => {
    const { ctx } = await dataset();
    const r = await getReports(ctx, { from: '2026-09-01', to: '2026-10-31' });
    expect(r.paymentsByMonth).toEqual([
      { month: '2026-09', approvedCount: 2, approvedPayable: '1750.00', paid: '1750.00', outstanding: '0.00' },
      { month: '2026-10', approvedCount: 1, approvedPayable: '500.00', paid: '200.00', outstanding: '300.00' },
    ]);
    // Without a range: from the first approval/payment month to this month.
    const all = await getReports(ctx, {});
    expect(all.paymentsByMonth.map((m) => m.month)).toEqual(['2026-09', '2026-10']);
    // A range starting in October still counts what was approved and paid before it.
    const oct = await getReports(ctx, { from: '2026-10-01', to: '2026-10-31' });
    expect(oct.paymentsByMonth).toEqual([{ month: '2026-10', approvedCount: 1, approvedPayable: '500.00', paid: '200.00', outstanding: '300.00' }]);
  });

  test('average days from received to settled, for claims settled in the range', async () => {
    const { ctx } = await dataset();
    expect((await getReports(ctx, { from: '2026-09-01', to: '2026-10-31' })).avgDaysToSettle).toEqual({ days: 4.5, claims: 2 });
    expect((await getReports(ctx, { from: '2026-09-05', to: '2026-09-30' })).avgDaysToSettle).toEqual({ days: 6, claims: 1 });
    expect((await getReports(ctx, { from: '2026-10-01', to: '2026-10-31' })).avgDaysToSettle).toEqual({ days: null, claims: 0 });
  });

  test('reports are for Admins; the range must be valid', async () => {
    const { org, admin } = await dataset();
    const h = await agentFor(await makeUser(org.id, 'handler'));
    expect((await h.get('/api/reports')).status).toBe(403);
    const ad = await agentFor(admin);
    expect((await ad.get('/api/reports?from=2026-09-01&to=2026-10-31')).status).toBe(200);
    expect((await ad.get('/api/reports?from=2026-10-31&to=2026-09-01')).status).toBe(400);
  });
});

describe('metrics', () => {
  test('the API serves Prometheus metrics including HTTP request counts', async () => {
    await request(testApp()).get('/health/live');
    const res = await request(testApp()).get('/metrics');
    expect(res.status).toBe(200);
    expect(res.text).toContain('http_requests_total');
    expect(res.text).toMatch(/http_requests_total\{method="GET",route="\/health\/live",status="200"\} \d+/);
  });
});
