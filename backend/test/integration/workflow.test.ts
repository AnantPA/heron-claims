import { beforeEach, describe, expect, test } from 'vitest';
import { getDb } from '../../src/db/db.js';
import { agentFor, emailJobs, makeClaim, makeOrg, makePolicy, makeRule, makeUser, resetDb } from '../helpers.js';

type Agent = Awaited<ReturnType<typeof agentFor>>;

/** Runs a claim action with the version the user currently sees (like the UI does). */
async function act(agent: Agent, id: number, action: string, body: Record<string, unknown> = {}) {
  const current = await agent.get(`/api/claims/${id}`);
  return agent.post(`/api/claims/${id}/${action}`).send({ version: current.body.version ?? 1, ...body });
}

async function setup() {
  const org = await makeOrg();
  const handler = await makeUser(org.id, 'handler');
  const admin = await makeUser(org.id, 'admin');
  const adj1 = await makeUser(org.id, 'adjuster');
  const adj2 = await makeUser(org.id, 'adjuster');
  const policy = await makePolicy(org.id, { excess: '250.00', cover_type: 'Home' });
  const claim = await makeClaim(org.id, { policy_id: policy.id });
  return {
    org,
    handler,
    admin,
    adj1,
    adj2,
    policy,
    claim,
    h: await agentFor(handler),
    ad: await agentFor(admin),
    a1: await agentFor(adj1),
    a2: await agentFor(adj2),
  };
}

describe('acknowledge', () => {
  beforeEach(resetDb);

  test('needs a linked policy, incident date, amount and type of loss (422 listing what is missing)', async () => {
    const s = await setup();
    const bare = await makeClaim(s.org.id, { policy_id: null, amount_claimed: null, loss_type: null });
    const res = await act(s.h, bare.id, 'acknowledge');
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('missing_values');
    expect(res.body.error.details.missing).toEqual(['policy', 'amountClaimed', 'lossType']);
  });

  test('cannot acknowledge while the form is still being read', async () => {
    const s = await setup();
    const reading = await makeClaim(s.org.id, { policy_id: s.policy.id, processing_status: 'processing' });
    const res = await act(s.h, reading.id, 'acknowledge');
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('processing_in_progress');
  });

  test('adjusters cannot acknowledge', async () => {
    const s = await setup();
    expect((await s.a1.post(`/api/claims/${s.claim.id}/acknowledge`).send({ version: 1 })).status).toBe(403);
  });

  test('with no matching rule the default rule applies: one approval from any Adjuster at Normal, adjusters emailed', async () => {
    const s = await setup();
    const res = await act(s.h, s.claim.id, 'acknowledge');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ state: 'in_assessment', priority: 'Normal', approvalRuleName: 'Default rule', overdue: false });
    expect(res.body.acknowledgedBy).toMatchObject({ id: s.handler.id });
    expect(res.body.approval).toMatchObject({ ruleId: null, ruleName: 'Default rule', approvalsRequired: 1, group: 'adjusters', approvalsGiven: 0 });
    const mails = await emailJobs();
    expect(mails.map((m) => m.to)).toEqual(expect.arrayContaining([[s.adj1.email], [s.adj2.email]]));
    expect(mails).toHaveLength(2);
    for (const m of mails) expect(m.subject).toContain(s.claim.reference);
    const audit = await getDb().selectFrom('audit_events').select('action').where('claim_id', '=', s.claim.id).execute();
    expect(audit.map((a) => a.action)).toContain('claim.acknowledged');
  });

  test('the first matching enabled rule decides, and the claim shows it', async () => {
    const s = await setup();
    await makeRule(s.org.id, { name: 'Off', enabled: false, approverGroup: 'admins' });
    await makeRule(s.org.id, {
      name: 'Water over 1000',
      conditions: [
        { field: 'loss_type', operator: 'in', value: ['Water damage', 'Storm'] },
        { field: 'amount_claimed', operator: 'greater_than', value: '1000.00' },
      ],
      approvalsRequired: 2,
      priority: 'High',
    });
    await makeRule(s.org.id, { name: 'Later', approverGroup: 'admins' });
    const res = await act(s.h, s.claim.id, 'acknowledge');
    expect(res.body.approval).toMatchObject({ ruleName: 'Water over 1000', approvalsRequired: 2, group: 'adjusters', priority: 'High' });
  });

  test('days from incident counts from the incident to the actual day received', async () => {
    const s = await setup();
    // Incident 2026-10-03, received Saturday 2026-10-10: 7 days.
    await makeRule(s.org.id, { name: 'Late', conditions: [{ field: 'days_from_incident', operator: 'greater_than', value: 6 }], approverGroup: 'admins' });
    const res = await act(s.h, s.claim.id, 'acknowledge');
    expect(res.body.approval.ruleName).toBe('Late');
  });

  test('cover type comes from the linked policy', async () => {
    const s = await setup();
    await makeRule(s.org.id, { name: 'Landlord', conditions: [{ field: 'cover_type', operator: 'equals', value: 'Landlord' }], approverGroup: 'admins' });
    const landlord = await makePolicy(s.org.id, { cover_type: 'Landlord' });
    const other = await makeClaim(s.org.id, { policy_id: landlord.id });
    expect((await act(s.h, s.claim.id, 'acknowledge')).body.approval.ruleName).toBe('Default rule');
    expect((await act(s.h, other.id, 'acknowledge')).body.approval.ruleName).toBe('Landlord');
  });

  test('an automatic denial rule denies the claim with its reason and emails the acknowledging handler', async () => {
    const s = await setup();
    await makeRule(s.org.id, { name: 'No water', outcome: 'auto_deny', denyReason: 'Water damage is excluded', conditions: [{ field: 'loss_type', operator: 'equals', value: 'Water damage' }] });
    const res = await act(s.h, s.claim.id, 'acknowledge');
    expect(res.body).toMatchObject({ state: 'denied', denialReason: 'Water damage is excluded', approvalRuleName: 'No water' });
    const mails = await emailJobs();
    expect(mails).toHaveLength(1);
    expect(mails[0].to).toEqual([s.handler.email]);
    expect(mails[0].text).toContain('Water damage is excluded');
  });

  test('named-user rules set the claim approvers', async () => {
    const s = await setup();
    await makeRule(s.org.id, { name: 'Named', approverGroup: 'users', userIds: [s.adj2.id] });
    const res = await act(s.h, s.claim.id, 'acknowledge');
    expect(res.body.approval).toMatchObject({ group: 'users', approvers: [{ id: s.adj2.id, name: s.adj2.name }] });
    expect((await s.a1.get(`/api/claims/${s.claim.id}`)).status).toBe(404);
    expect((await s.a2.get(`/api/claims/${s.claim.id}`)).status).toBe(200);
    expect((await emailJobs())[0].to).toEqual([s.adj2.email]);
  });
});

describe('assessment', () => {
  beforeEach(resetDb);

  test('approving before a settlement amount is set is refused', async () => {
    const s = await setup();
    await act(s.h, s.claim.id, 'acknowledge');
    const res = await act(s.a1, s.claim.id, 'approve');
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('settlement_amount_required');
  });

  test('two approvals must come from different people; then approved with payable = settlement − excess', async () => {
    const s = await setup();
    await makeRule(s.org.id, { name: 'Two', approvalsRequired: 2 });
    await act(s.h, s.claim.id, 'acknowledge');
    expect((await act(s.a1, s.claim.id, 'settlement-amount', { amount: '1000.00' })).body.settlementAmount).toBe('1000.00');
    const first = await act(s.a1, s.claim.id, 'approve');
    expect(first.body).toMatchObject({ state: 'in_assessment', approval: { approvalsGiven: 1 } });
    const again = await act(s.a1, s.claim.id, 'approve');
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('already_approved');
    const second = await act(s.a2, s.claim.id, 'approve');
    expect(second.status).toBe(200);
    expect(second.body).toMatchObject({ state: 'approved', amountPayable: '750.00', amountPaid: '0.00', amountOutstanding: '750.00' });
    expect(second.body.approvedAt).toBeTruthy();
  });

  test('payable is never below zero when the excess is larger than the settlement', async () => {
    const s = await setup();
    await act(s.h, s.claim.id, 'acknowledge');
    await act(s.a1, s.claim.id, 'settlement-amount', { amount: '100.00' });
    const res = await act(s.a1, s.claim.id, 'approve');
    expect(res.body).toMatchObject({ state: 'approved', amountPayable: '0.00' });
  });

  test('changing the amount invalidates approvals already given and emails those approvers', async () => {
    const s = await setup();
    await makeRule(s.org.id, { name: 'Two', approvalsRequired: 2 });
    await act(s.h, s.claim.id, 'acknowledge');
    await act(s.a1, s.claim.id, 'settlement-amount', { amount: '1000.00' });
    await act(s.a1, s.claim.id, 'approve');
    const before = (await emailJobs()).length;
    const res = await act(s.a2, s.claim.id, 'settlement-amount', { amount: '900.00' });
    expect(res.body).toMatchObject({ settlementAmount: '900.00', approval: { approvalsGiven: 0 } });
    expect(res.body.decisions[0]).toMatchObject({ kind: 'approve', counts: false });
    const mails = (await emailJobs()).slice(before);
    expect(mails).toHaveLength(1);
    expect(mails[0].to).toEqual([s.adj1.email]);
    // The first approver can approve the new amount.
    expect((await act(s.a1, s.claim.id, 'approve')).body.approval.approvalsGiven).toBe(1);
  });

  test('nobody can approve a claim they acknowledged', async () => {
    const s = await setup();
    await makeRule(s.org.id, { name: 'Admins', approverGroup: 'admins' });
    await act(s.ad, s.claim.id, 'acknowledge');
    await act(s.ad, s.claim.id, 'settlement-amount', { amount: '500.00' });
    const res = await act(s.ad, s.claim.id, 'approve');
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('acknowledger_cannot_approve');
    const admin2 = await agentFor(await makeUser(s.org.id, 'admin'));
    expect((await act(admin2, s.claim.id, 'approve')).body.state).toBe('approved');
  });

  test('only the approver group acts: an adjuster cannot see an Admins claim, an Admin outside the group gets 403', async () => {
    const s = await setup();
    await act(s.h, s.claim.id, 'acknowledge'); // default rule: adjusters
    await act(s.a1, s.claim.id, 'settlement-amount', { amount: '500.00' });
    const res = await act(s.ad, s.claim.id, 'approve');
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('not_in_approver_group');
    const other = await makeClaim(s.org.id, { policy_id: s.policy.id });
    await makeRule(s.org.id, { name: 'Admins', approverGroup: 'admins' });
    await act(s.h, other.id, 'acknowledge');
    expect((await s.a1.post(`/api/claims/${other.id}/settlement-amount`).send({ version: 2, amount: '10' })).status).toBe(404);
  });

  test('a stale version is a 409 and nothing changes', async () => {
    const s = await setup();
    await act(s.h, s.claim.id, 'acknowledge');
    const seen = (await s.a1.get(`/api/claims/${s.claim.id}`)).body.version;
    await s.a2.post(`/api/claims/${s.claim.id}/settlement-amount`).send({ version: seen, amount: '800.00' });
    const res = await s.a1.post(`/api/claims/${s.claim.id}/settlement-amount`).send({ version: seen, amount: '700.00' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('version_conflict');
    expect((await s.h.get(`/api/claims/${s.claim.id}`)).body.settlementAmount).toBe('800.00');
  });
});

describe('information requests, denial and reassignment', () => {
  beforeEach(resetDb);

  test('request information emails the acknowledger; the answer sends it back, rules re-run and old approvals no longer count', async () => {
    const s = await setup();
    await makeRule(s.org.id, { name: 'Two', approvalsRequired: 2 });
    await act(s.h, s.claim.id, 'acknowledge');
    await act(s.a1, s.claim.id, 'settlement-amount', { amount: '1000.00' });
    await act(s.a1, s.claim.id, 'approve');
    const before = (await emailJobs()).length;
    const asked = await act(s.a2, s.claim.id, 'request-information', { question: 'Do you have a plumber invoice?' });
    expect(asked.body.state).toBe('information_requested');
    expect(asked.body.messages).toMatchObject([{ kind: 'question', body: 'Do you have a plumber invoice?', user: { id: s.adj2.id } }]);
    const mails = (await emailJobs()).slice(before);
    expect(mails).toHaveLength(1);
    expect(mails[0].to).toEqual([s.handler.email]);
    expect(mails[0].text).toContain('Do you have a plumber invoice?');
    // The asker still sees the claim; adjusters can't answer.
    expect((await s.a2.get(`/api/claims/${s.claim.id}`)).status).toBe(200);
    expect((await act(s.a2, s.claim.id, 'respond', { answer: 'x' })).status).toBe(403);

    await makeRule(s.org.id, { name: 'Ignored, later in order', approverGroup: 'admins' });
    const back = await act(s.h, s.claim.id, 'respond', { answer: 'Invoice attached to the file.' });
    expect(back.status).toBe(200);
    expect(back.body).toMatchObject({ state: 'in_assessment', settlementAmount: '1000.00', approval: { ruleName: 'Two', approvalsGiven: 0 } });
    expect(back.body.messages.map((m: { kind: string }) => m.kind)).toEqual(['question', 'answer']);
  });

  test('the answer re-runs the rules, which can deny the claim', async () => {
    const s = await setup();
    await act(s.h, s.claim.id, 'acknowledge');
    await act(s.a1, s.claim.id, 'request-information', { question: 'Amount?' });
    await makeRule(s.org.id, { name: 'Too big', outcome: 'auto_deny', denyReason: 'Over limit', conditions: [{ field: 'amount_claimed', operator: 'greater_than', value: 5000 }] });
    const edit = await s.h.patch(`/api/claims/${s.claim.id}`).send({ version: (await s.h.get(`/api/claims/${s.claim.id}`)).body.version, values: { amountClaimed: '9000' } });
    expect(edit.status).toBe(200);
    const back = await act(s.h, s.claim.id, 'respond', { answer: 'It was 9000.' });
    expect(back.body).toMatchObject({ state: 'denied', denialReason: 'Over limit' });
  });

  test('deny needs a reason, emails the acknowledger and is final', async () => {
    const s = await setup();
    await act(s.h, s.claim.id, 'acknowledge');
    expect((await act(s.a1, s.claim.id, 'deny', { reason: '' })).status).toBe(400);
    const before = (await emailJobs()).length;
    const res = await act(s.a1, s.claim.id, 'deny', { reason: 'Wear and tear is excluded' });
    expect(res.body).toMatchObject({ state: 'denied', denialReason: 'Wear and tear is excluded', deniedBy: { id: s.adj1.id } });
    expect((await emailJobs()).slice(before).map((m) => m.to)).toEqual([[s.handler.email]]);
    for (const [agent, action, body] of [
      [s.a1, 'settlement-amount', { amount: '1' }],
      [s.a1, 'approve', {}],
      [s.a1, 'request-information', { question: 'q' }],
      [s.h, 'acknowledge', {}],
      [s.ad, 'settle', {}],
    ] as const) {
      const r = await act(agent, s.claim.id, action, body);
      expect(r.status, action).toBe(409);
      expect(r.body.error.code).toBe('invalid_state');
    }
    expect((await s.h.patch(`/api/claims/${s.claim.id}`).send({ version: res.body.version, values: { description: 'x' } })).status).toBe(409);
  });

  test('an Admin reassigns the approvals to named adjusters; they are emailed and earlier approvals by kept people still count', async () => {
    const s = await setup();
    const adj3 = await makeUser(s.org.id, 'adjuster');
    await makeRule(s.org.id, { name: 'Two', approvalsRequired: 2 });
    await act(s.h, s.claim.id, 'acknowledge');
    await act(s.a1, s.claim.id, 'settlement-amount', { amount: '1000.00' });
    await act(s.a1, s.claim.id, 'approve');
    expect((await act(s.h, s.claim.id, 'reassign', { userIds: [adj3.id, s.adj1.id] })).status).toBe(403);
    expect((await act(s.ad, s.claim.id, 'reassign', { userIds: [adj3.id] })).body.error.code).toBe('not_enough_approvers');
    expect((await act(s.ad, s.claim.id, 'reassign', { userIds: [adj3.id, s.handler.id] })).body.error.code).toBe('invalid_approvers');
    const before = (await emailJobs()).length;
    const res = await act(s.ad, s.claim.id, 'reassign', { userIds: [adj3.id, s.adj1.id] });
    expect(res.status).toBe(200);
    expect(res.body.approval).toMatchObject({ group: 'users', approvalsGiven: 1 });
    expect(res.body.approval.approvers.map((a: { id: number }) => a.id).sort()).toEqual([s.adj1.id, adj3.id].sort());
    expect((await emailJobs()).slice(before).flatMap((m) => m.to)).toEqual([adj3.email]);
    // adj2 is no longer an approver and never decided, so the claim is hidden from them.
    expect((await s.a2.get(`/api/claims/${s.claim.id}`)).status).toBe(404);
    const final = await act(await agentFor(adj3), s.claim.id, 'approve');
    expect(final.body.state).toBe('approved');
  });

  test('reassigning away from someone who approved removes their approval', async () => {
    const s = await setup();
    await makeRule(s.org.id, { name: 'Two', approvalsRequired: 2 });
    await act(s.h, s.claim.id, 'acknowledge');
    await act(s.a1, s.claim.id, 'settlement-amount', { amount: '1000.00' });
    await act(s.a1, s.claim.id, 'approve');
    const adj3 = await makeUser(s.org.id, 'adjuster');
    const res = await act(s.ad, s.claim.id, 'reassign', { userIds: [adj3.id, s.adj2.id] });
    expect(res.body.approval.approvalsGiven).toBe(0);
  });
});
