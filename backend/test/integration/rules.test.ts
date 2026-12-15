import { beforeEach, describe, expect, test } from 'vitest';
import { getDb } from '../../src/db/db.js';
import { evaluateRules } from '../../src/rules/engine.js';
import type { RuleCondition } from '../../src/db/types.js';
import { toMinor } from '../../src/lib/money.js';
import { daysBetween } from '../../src/lib/time.js';
import { agentFor, makeClaim, makeOrg, makePolicy, makeUser, resetDb } from '../helpers.js';

const bigClaims = {
  name: 'Big claims',
  combinator: 'AND',
  conditions: [{ field: 'amount_claimed', operator: 'greater_than', value: 5000 }],
  outcome: 'require_approval',
  approvalsRequired: 1,
  approverGroup: 'admins',
  priority: 'High',
};

async function setup() {
  const org = await makeOrg();
  const admin = await makeUser(org.id, 'admin');
  const handler = await makeUser(org.id, 'handler');
  const adj = await makeUser(org.id, 'adjuster');
  return { org, admin, handler, adj, ad: await agentFor(admin), h: await agentFor(handler) };
}

async function auditActions(orgId: number) {
  const rows = await getDb().selectFrom('audit_events').select(['action', 'entity_type']).where('org_id', '=', orgId).orderBy('id').execute();
  return rows.filter((r) => r.entity_type === 'rule').map((r) => r.action);
}

describe('approval rules admin', () => {
  beforeEach(resetDb);

  test('only Admins manage rules', async () => {
    const s = await setup();
    expect((await s.h.get('/api/rules')).status).toBe(403);
    expect((await s.h.post('/api/rules').send(bigClaims)).status).toBe(403);
  });

  test('create, edit, turn off, reorder and delete — each audited', async () => {
    const s = await setup();
    const a = await s.ad.post('/api/rules').send(bigClaims);
    expect(a.status).toBe(201);
    expect(a.body).toMatchObject({
      name: 'Big claims',
      position: 1,
      enabled: true,
      conditions: [{ field: 'amount_claimed', operator: 'greater_than', value: '5000.00' }],
      approvalsRequired: 1,
      approverGroup: 'admins',
      priority: 'High',
    });
    const b = await s.ad.post('/api/rules').send({
      name: 'Named',
      combinator: 'OR',
      conditions: [{ field: 'loss_type', operator: 'in', value: ['Fire', 'Theft'] }],
      outcome: 'require_approval',
      approvalsRequired: 1,
      approverGroup: 'users',
      approverUserIds: [s.adj.id],
      priority: 'Urgent',
    });
    expect(b.status).toBe(201);
    expect(b.body.approverUsers).toEqual([{ id: s.adj.id, name: s.adj.name }]);

    const edited = await s.ad.put(`/api/rules/${a.body.id}`).send({ ...bigClaims, name: 'Very big claims', approvalsRequired: 1 });
    expect(edited.status).toBe(200);
    expect(edited.body.name).toBe('Very big claims');

    const off = await s.ad.patch(`/api/rules/${a.body.id}`).send({ enabled: false });
    expect(off.body.enabled).toBe(false);

    const reordered = await s.ad.post('/api/rules/reorder').send({ ids: [b.body.id, a.body.id] });
    expect(reordered.status).toBe(200);
    expect(reordered.body.items.map((r: { id: number; position: number }) => [r.id, r.position])).toEqual([
      [b.body.id, 1],
      [a.body.id, 2],
    ]);
    expect((await s.ad.post('/api/rules/reorder').send({ ids: [b.body.id] })).status).toBe(400);

    expect((await s.ad.delete(`/api/rules/${b.body.id}`)).status).toBe(204);
    expect((await s.ad.get('/api/rules')).body.items.map((r: { id: number }) => r.id)).toEqual([a.body.id]);
    expect(await auditActions(s.org.id)).toEqual(['rule.created', 'rule.created', 'rule.updated', 'rule.disabled', 'rule.reordered', 'rule.deleted']);
  });

  test('invalid rules are refused', async () => {
    const s = await setup();
    const wrongOp = await s.ad.post('/api/rules').send({ ...bigClaims, conditions: [{ field: 'loss_type', operator: 'greater_than', value: 'Fire' }] });
    expect(wrongOp.status).toBe(400);
    expect((await s.ad.post('/api/rules').send({ ...bigClaims, conditions: [] })).status).toBe(400);
    expect((await s.ad.post('/api/rules').send({ ...bigClaims, outcome: 'auto_deny' })).status).toBe(400);
  });

  test('approvers must be enough active Adjusters/Admins of this organisation', async () => {
    const s = await setup();
    const other = await makeOrg();
    const outsider = await makeUser(other.id, 'adjuster');
    const named = (ids: number[], n = 1) => ({ ...bigClaims, approverGroup: 'users', approverUserIds: ids, approvalsRequired: n });
    expect((await s.ad.post('/api/rules').send(named([outsider.id]))).body.error.code).toBe('invalid_approvers');
    expect((await s.ad.post('/api/rules').send(named([s.handler.id]))).body.error.code).toBe('invalid_approvers');
    // Only one admin exists, so two Admin approvals could never be given.
    const res = await s.ad.post('/api/rules').send({ ...bigClaims, approvalsRequired: 2 });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('not_enough_approvers');
  });

  test('preview shows how many existing claims a draft matches, and the first matches', async () => {
    const s = await setup();
    await makeClaim(s.org.id, { amount_claimed: '6000.00' });
    await makeClaim(s.org.id, { amount_claimed: '7000.00' });
    await makeClaim(s.org.id, { amount_claimed: '100.00' });
    const res = await s.ad.post('/api/rules/preview').send({ combinator: 'AND', conditions: bigClaims.conditions });
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(2);
    expect(res.body.matches.map((m: { amountClaimed: string }) => m.amountClaimed).sort()).toEqual(['6000.00', '7000.00']);
  });
});

describe('preview uses the same rules as acknowledgement', () => {
  beforeEach(resetDb);

  test('SQL preview and the evaluator agree on the same claims', async () => {
    const s = await setup();
    const home = await makePolicy(s.org.id, { cover_type: 'Home' });
    const landlord = await makePolicy(s.org.id, { cover_type: 'Landlord' });
    const fixtures = [
      { amount_claimed: '5000.00', loss_type: 'Fire', incident_date: '2026-10-01', policy_id: home.id },
      { amount_claimed: '5000.01', loss_type: 'Fire', incident_date: '2026-09-01', policy_id: landlord.id },
      { amount_claimed: '120.50', loss_type: 'Theft', incident_date: '2026-10-10', policy_id: null },
      { amount_claimed: null, loss_type: 'Storm', incident_date: '2026-10-09', policy_id: home.id },
      { amount_claimed: '99999.99', loss_type: null, incident_date: null, policy_id: landlord.id },
      { amount_claimed: '18450.00', loss_type: 'Water damage', incident_date: '2026-10-03', policy_id: home.id },
      { amount_claimed: '0.99', loss_type: 'Other', incident_date: '2026-01-01', policy_id: null },
      { amount_claimed: '2500.00', loss_type: 'Accidental damage', incident_date: '2026-10-08', policy_id: landlord.id },
      { amount_claimed: '750.00', loss_type: 'Water damage', incident_date: '2026-10-11', policy_id: home.id },
      { amount_claimed: '3000.00', loss_type: 'Storm', incident_date: '2026-08-15', policy_id: landlord.id },
    ] as const;
    const claims = [];
    for (const f of fixtures) claims.push(await makeClaim(s.org.id, { ...f }));
    const covers = new Map([[home.id, 'Home'], [landlord.id, 'Landlord']] as const);

    const drafts: Array<{ combinator: 'AND' | 'OR'; conditions: RuleCondition[] }> = [
      { combinator: 'AND', conditions: [{ field: 'amount_claimed', operator: 'greater_than', value: '5000.00' }] },
      { combinator: 'AND', conditions: [{ field: 'amount_claimed', operator: 'less_than', value: '750.00' }] },
      { combinator: 'AND', conditions: [{ field: 'amount_claimed', operator: 'equals', value: '18450.00' }] },
      { combinator: 'AND', conditions: [{ field: 'loss_type', operator: 'not_equals', value: 'Fire' }] },
      { combinator: 'AND', conditions: [{ field: 'loss_type', operator: 'in', value: ['Storm', 'Water damage'] }] },
      { combinator: 'AND', conditions: [{ field: 'cover_type', operator: 'equals', value: 'Landlord' }] },
      { combinator: 'AND', conditions: [{ field: 'cover_type', operator: 'not_equals', value: 'Landlord' }] },
      { combinator: 'AND', conditions: [{ field: 'days_from_incident', operator: 'greater_than', value: 7 }] },
      { combinator: 'AND', conditions: [{ field: 'days_from_incident', operator: 'in', value: [0, 1, 2] }] },
      {
        combinator: 'AND',
        conditions: [
          { field: 'cover_type', operator: 'equals', value: 'Home' },
          { field: 'amount_claimed', operator: 'greater_than', value: '1000.00' },
        ],
      },
      {
        combinator: 'OR',
        conditions: [
          { field: 'loss_type', operator: 'equals', value: 'Theft' },
          { field: 'days_from_incident', operator: 'less_than', value: 3 },
        ],
      },
    ];

    for (const draft of drafts) {
      const res = await s.ad.post('/api/rules/preview').send(draft);
      expect(res.status).toBe(200);
      const viaSql = res.body.matches.map((m: { id: number }) => m.id).sort((x: number, y: number) => x - y);
      const viaJs = claims
        .filter(
          (c) =>
            evaluateRules(
              [
                {
                  id: 1,
                  name: 'draft',
                  enabled: true,
                  combinator: draft.combinator,
                  conditions: draft.conditions,
                  outcome: 'require_approval',
                  approvalsRequired: 1,
                  approverGroup: 'adjusters',
                  priority: 'Normal',
                  denyReason: null,
                  userIds: [],
                },
              ],
              {
                amountClaimed: c.amount_claimed === null ? null : toMinor(c.amount_claimed),
                lossType: c.loss_type,
                coverType: c.policy_id ? (covers.get(c.policy_id) ?? null) : null,
                daysFromIncident: c.incident_date ? daysBetween(c.incident_date, c.received_date) : null,
              },
            ).ruleId === 1,
        )
        .map((c) => c.id)
        .sort((x, y) => x - y);
      expect(viaSql, JSON.stringify(draft)).toEqual(viaJs);
      expect(res.body.total).toBe(viaJs.length);
    }
  });
});
