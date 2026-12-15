import { beforeEach, describe, expect, test } from 'vitest';
import { getDb } from '../../src/db/db.js';
import { recordPayment } from '../../src/services/claims/payments.js';
import { userCtx } from '../../src/services/context.js';
import { toSessionUser } from '../../src/services/auth.js';
import { agentFor, makeClaim, makeOrg, makePolicy, makeUser, resetDb } from '../helpers.js';

type Agent = Awaited<ReturnType<typeof agentFor>>;

async function act(agent: Agent, id: number, action: string, body: Record<string, unknown> = {}) {
  const current = await agent.get(`/api/claims/${id}`);
  return agent.post(`/api/claims/${id}/${action}`).send({ version: current.body.version ?? 1, ...body });
}

async function setup(payable = '750.00') {
  const org = await makeOrg();
  const admin = await makeUser(org.id, 'admin');
  const handler = await makeUser(org.id, 'handler');
  const policy = await makePolicy(org.id, { excess: '250.00' });
  const claim = await makeClaim(org.id, {
    policy_id: policy.id,
    state: 'approved',
    acknowledged_by_user_id: handler.id,
    acknowledged_at: new Date('2026-10-12T10:00:00Z'),
    approval_rule_name: 'Default rule',
    approvals_required: 1,
    approver_group: 'adjusters',
    priority: 'Normal',
    settlement_amount: '1000.00',
    amount_payable: payable,
    approved_at: new Date('2026-10-14T10:00:00Z'),
  });
  return { org, admin, handler, policy, claim, ad: await agentFor(admin), h: await agentFor(handler) };
}

describe('payments', () => {
  beforeEach(resetDb);

  test('only Admins record payments, and only on approved or partly paid claims', async () => {
    const s = await setup();
    expect((await act(s.h, s.claim.id, 'payments', { amount: '10', reference: 'P1', date: '2026-10-20' })).status).toBe(403);
    const assessing = await makeClaim(s.org.id, { policy_id: s.policy.id, state: 'in_assessment', approver_group: 'adjusters', approvals_required: 1 });
    const res = await act(s.ad, assessing.id, 'payments', { amount: '10', reference: 'P1', date: '2026-10-20' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('invalid_state');
  });

  test('a first partial payment makes the claim partly paid; reaching the payable amount settles it', async () => {
    const s = await setup();
    const first = await act(s.ad, s.claim.id, 'payments', { amount: '500.00', reference: 'BACS-1', date: '2026-10-20' });
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ state: 'partly_paid', amountPaid: '500.00', amountOutstanding: '250.00' });
    expect(first.body.payments).toMatchObject([{ amount: '500.00', reference: 'BACS-1', date: '2026-10-20', recordedBy: s.admin.name }]);
    const second = await act(s.ad, s.claim.id, 'payments', { amount: '250', reference: 'BACS-2', date: '2026-10-21' });
    expect(second.body).toMatchObject({ state: 'settled', amountPaid: '750.00', amountOutstanding: '0.00' });
    expect(second.body.settledAt).toBeTruthy();
    expect((await act(s.ad, s.claim.id, 'payments', { amount: '1', reference: 'BACS-3', date: '2026-10-22' })).body.error.code).toBe('invalid_state');
  });

  test('payments can never add up to more than the amount payable', async () => {
    const s = await setup();
    await act(s.ad, s.claim.id, 'payments', { amount: '700', reference: 'A', date: '2026-10-20' });
    const res = await act(s.ad, s.claim.id, 'payments', { amount: '50.01', reference: 'B', date: '2026-10-20' });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('exceeds_payable');
    expect((await s.ad.get(`/api/claims/${s.claim.id}`)).body.amountPaid).toBe('700.00');
  });

  test('amount must be positive and the date a real date', async () => {
    const s = await setup();
    expect((await act(s.ad, s.claim.id, 'payments', { amount: '0', reference: 'Z', date: '2026-10-20' })).status).toBe(400);
    expect((await act(s.ad, s.claim.id, 'payments', { amount: '10', reference: 'Z', date: '2026-02-30' })).status).toBe(400);
    expect((await act(s.ad, s.claim.id, 'payments', { amount: '10', reference: '', date: '2026-10-20' })).status).toBe(400);
  });

  test('the same payment reference cannot be recorded twice on a claim', async () => {
    const s = await setup();
    await act(s.ad, s.claim.id, 'payments', { amount: '10', reference: 'DUP', date: '2026-10-20' });
    const res = await act(s.ad, s.claim.id, 'payments', { amount: '10', reference: 'DUP', date: '2026-10-21' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('duplicate_payment_reference');
  });

  test('concurrent payments cannot exceed payable', async () => {
    const s = await setup('1000.00');
    const ctx = userCtx(toSessionUser(s.admin));
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, (_, i) => recordPayment(ctx, s.claim.id, { amount: '300.00', reference: `C${i}`, date: '2026-10-20' })),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(3);
    const rows = await getDb().selectFrom('payments').select('amount').where('claim_id', '=', s.claim.id).execute();
    expect(rows.reduce((sum, r) => sum + Number(r.amount), 0)).toBe(900);
    const claim = await getDb().selectFrom('claims').selectAll().where('id', '=', s.claim.id).executeTakeFirstOrThrow();
    expect(claim).toMatchObject({ amount_paid: '900.00', state: 'partly_paid' });
  });

  test('when nothing is payable an Admin marks the claim settled; payments are refused', async () => {
    const s = await setup('0.00');
    expect((await act(s.ad, s.claim.id, 'payments', { amount: '1', reference: 'X', date: '2026-10-20' })).body.error.code).toBe('exceeds_payable');
    expect((await act(s.h, s.claim.id, 'settle')).status).toBe(403);
    const res = await act(s.ad, s.claim.id, 'settle');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ state: 'settled' });
  });

  test('mark settled is only for approved claims with nothing payable', async () => {
    const s = await setup('750.00');
    const res = await act(s.ad, s.claim.id, 'settle');
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('amount_payable_not_zero');
  });

  test('a payment writes the audit entry and webhook deliveries in the same change', async () => {
    const s = await setup();
    const hook = await getDb()
      .insertInto('webhooks')
      .values({ org_id: s.org.id, url: 'http://webhook-sink:8090/hooks', events: JSON.stringify(['claim.payment_recorded', 'claim.status_changed']), secret: 's' })
      .executeTakeFirstOrThrow();
    await getDb()
      .insertInto('webhooks')
      .values({ org_id: s.org.id, url: 'http://webhook-sink:8090/other', events: JSON.stringify(['claim.approved']), secret: 's' })
      .execute();
    await act(s.ad, s.claim.id, 'payments', { amount: '100', reference: 'W1', date: '2026-10-20' });
    const deliveries = await getDb().selectFrom('webhook_deliveries').selectAll().orderBy('id').execute();
    expect(deliveries.map((d) => [d.webhook_id, d.event_type])).toEqual([
      [Number(hook.insertId), 'claim.payment_recorded'],
      [Number(hook.insertId), 'claim.status_changed'],
    ]);
    const payload = deliveries[1].payload as any;
    expect(payload).toMatchObject({ type: 'claim.status_changed', data: { previousState: 'approved', newState: 'partly_paid', claim: { id: s.claim.id, state: 'partly_paid' } } });
    expect((deliveries[0].payload as any).data.payment).toMatchObject({ amount: '100.00', reference: 'W1', date: '2026-10-20' });
    const jobs = await getDb().selectFrom('jobs').select(['type', 'payload']).where('type', '=', 'deliver_webhook').execute();
    expect(jobs).toHaveLength(2);
    const audit = await getDb().selectFrom('audit_events').selectAll().where('claim_id', '=', s.claim.id).execute();
    expect(audit.find((a) => a.action === 'payment.recorded')).toMatchObject({ entity_type: 'payment', actor_label: s.admin.name });
  });
});
