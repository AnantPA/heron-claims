import { beforeEach, describe, expect, test } from 'vitest';
import { getDb } from '../../src/db/db.js';
import { agentFor, emailJobs, makeClaim, makeOrg, makeUser, resetDb } from '../helpers.js';

async function setup() {
  const org = await makeOrg();
  const handler = await makeUser(org.id, 'handler', { name: 'Hana Handler' });
  const admin = await makeUser(org.id, 'admin', { name: 'Ada Admin' });
  const assigned = await makeUser(org.id, 'adjuster', { name: 'Adam Adjuster' });
  const outsider = await makeUser(org.id, 'adjuster', { name: 'Olive Outsider' });
  const claim = await makeClaim(org.id, { state: 'in_assessment', approver_group: 'users', approvals_required: 1 });
  await getDb().insertInto('claim_approvers').values({ claim_id: claim.id, user_id: assigned.id }).execute();
  return { org, handler, admin, assigned, outsider, claim, h: await agentFor(handler) };
}

describe('claim comments', () => {
  beforeEach(resetDb);

  test('anyone who can see the claim comments; @mentions are stored and the mentioned people emailed', async () => {
    const s = await setup();
    const body = `@[Adam Adjuster](${s.assigned.id}) can you check the invoice? cc @[Ada Admin](${s.admin.id})`;
    const res = await s.h.post(`/api/claims/${s.claim.id}/comments`).send({ body });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ body, user: { id: s.handler.id, name: 'Hana Handler' } });
    expect(res.body.mentions.map((m: { id: number }) => m.id).sort()).toEqual([s.assigned.id, s.admin.id].sort());
    const mails = await emailJobs();
    expect(mails.map((m) => m.to[0]).sort()).toEqual([s.assigned.email, s.admin.email].sort());
    expect(mails[0].subject).toContain('Hana Handler mentioned you');
    const detail = await s.h.get(`/api/claims/${s.claim.id}`);
    expect(detail.body.comments).toHaveLength(1);
    expect(detail.body.comments[0].mentions).toHaveLength(2);
    // Adding a comment doesn't change the claim's version (no edit conflicts from comments).
    expect(detail.body.version).toBe(s.claim.version);
  });

  test('only people who can see the claim can be mentioned', async () => {
    const s = await setup();
    const res = await s.h.post(`/api/claims/${s.claim.id}/comments`).send({ body: `@[Olive Outsider](${s.outsider.id}) look` });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('cannot_mention');
    expect(res.body.error.message).toContain('Olive Outsider');
    const mentionable = await s.h.get(`/api/claims/${s.claim.id}/mentionable`);
    expect(mentionable.body.items.map((u: { name: string }) => u.name).sort()).toEqual(['Ada Admin', 'Adam Adjuster', 'Hana Handler']);
  });

  test('people who cannot see the claim cannot comment; empty comments are refused', async () => {
    const s = await setup();
    const outsider = await agentFor(s.outsider);
    expect((await outsider.post(`/api/claims/${s.claim.id}/comments`).send({ body: 'hi' })).status).toBe(404);
    expect((await s.h.post(`/api/claims/${s.claim.id}/comments`).send({ body: '   ' })).status).toBe(400);
  });

  test('mentioning yourself sends no email', async () => {
    const s = await setup();
    await s.h.post(`/api/claims/${s.claim.id}/comments`).send({ body: `note to @[Hana Handler](${s.handler.id})` });
    expect(await emailJobs()).toEqual([]);
  });
});
