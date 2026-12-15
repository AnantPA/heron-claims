import { sql } from 'kysely';
import { conflict, forbidden, invalidState, unprocessable } from '../../lib/errors.js';
import { fromMinor, toMinor } from '../../lib/money.js';
import { recordAudit } from '../audit.js';
import { requireUserActor, type Ctx } from '../context.js';
import { notifyNeedsApproval } from '../notifications.js';
import { getPolicy } from '../policies.js';
import { assertApproversPossible } from '../rules.js';
import { mutateClaim } from './mutate.js';
import { money } from './serialize.js';
import { namedApproverIds } from './visibility.js';
import { assertApprover, invalidateApprovals, validApprovals } from './workflow.js';

/**
 * Anyone in the approver group sets (or changes) the settlement amount. Approvals already given
 * were for the old amount, so they stop counting and those approvers are asked again.
 */
export async function setSettlementAmount(ctx: Ctx, claimId: number, input: { version: number; amount: string }) {
  return mutateClaim(ctx, claimId, input.version, async (trx, claim) => {
    if (claim.state !== 'in_assessment') throw invalidState('set the settlement amount on', claim.state);
    await assertApprover(trx, ctx, claim);
    const amount = toMinor(input.amount);
    if (amount <= 0) throw unprocessable('invalid_amount', 'The settlement amount must be more than zero.');
    const from = money(claim.settlement_amount);
    if (claim.settlement_amount !== null && toMinor(claim.settlement_amount) === amount) return;
    const invalidated = await invalidateApprovals(trx, claimId, ctx.now);
    await trx
      .updateTable('claims')
      .set({ settlement_amount: fromMinor(amount), settlement_revision: sql`settlement_revision + 1` })
      .where('id', '=', claimId)
      .execute();
    await recordAudit(trx, ctx, {
      entityType: 'claim',
      entityId: claimId,
      claimId,
      action: 'claim.settlement_amount_set',
      details: { from, to: fromMinor(amount), approvalsInvalidated: invalidated.length },
    });
    if (invalidated.length) {
      const after = await trx.selectFrom('claims').selectAll().where('id', '=', claimId).executeTakeFirstOrThrow();
      await notifyNeedsApproval(trx, after, { onlyUserIds: invalidated, reason: 'amount_changed' });
    }
  });
}

/**
 * An approver approves the current settlement amount. Each person counts once, the person who
 * acknowledged the claim can't approve it, and when the required number of different people have
 * approved, the claim is Approved with payable = settlement − policy excess (never below zero).
 */
export async function approve(ctx: Ctx, claimId: number, input: { version: number }) {
  return mutateClaim(ctx, claimId, input.version, async (trx, claim) => {
    if (claim.state !== 'in_assessment') throw invalidState('approve', claim.state);
    const user = await assertApprover(trx, ctx, claim);
    if (claim.acknowledged_by_user_id === user.id) {
      throw forbidden('You acknowledged this claim, so someone else has to approve it.', 'acknowledger_cannot_approve');
    }
    if (claim.settlement_amount === null) {
      throw unprocessable('settlement_amount_required', 'Set the settlement amount before approving.');
    }
    const valid = await validApprovals(trx, claim);
    if (valid.some((d) => d.user_id === user.id)) throw conflict('already_approved', 'You have already approved this amount.');
    await trx
      .insertInto('claim_decisions')
      .values({
        claim_id: claimId,
        user_id: user.id,
        kind: 'approve',
        settlement_amount: claim.settlement_amount,
        settlement_revision: claim.settlement_revision,
        created_at: ctx.now,
      })
      .execute();
    const given = valid.length + 1;
    const required = claim.approvals_required ?? 1;
    await recordAudit(trx, ctx, {
      entityType: 'claim',
      entityId: claimId,
      claimId,
      action: 'claim.approval_given',
      details: { amount: money(claim.settlement_amount), approvalsGiven: given, approvalsRequired: required },
    });
    if (given < required) return;
    const policy = await getPolicy(ctx.orgId, claim.policy_id!, trx);
    const payable = Math.max(0, toMinor(claim.settlement_amount) - toMinor(policy.excess));
    await trx
      .updateTable('claims')
      .set({ state: 'approved', approved_at: ctx.now, amount_payable: fromMinor(payable) })
      .where('id', '=', claimId)
      .execute();
    await recordAudit(trx, ctx, {
      entityType: 'claim',
      entityId: claimId,
      claimId,
      action: 'claim.approved',
      details: { settlementAmount: money(claim.settlement_amount), excess: money(policy.excess), amountPayable: fromMinor(payable) },
    });
  });
}

/**
 * Admin hands a claim's approvals to named Adjusters (e.g. someone is on holiday). Approvals by
 * people who stay approvers still count; the others' no longer do. Named people who still need to
 * approve are emailed.
 */
export async function reassign(ctx: Ctx, claimId: number, input: { version: number; userIds: number[] }) {
  const admin = requireUserActor(ctx);
  if (admin.role !== 'admin') throw forbidden();
  const userIds = [...new Set(input.userIds)];
  return mutateClaim(ctx, claimId, input.version, async (trx, claim) => {
    if (claim.state !== 'in_assessment') throw invalidState('reassign', claim.state);
    await assertApproversPossible(trx, ctx.orgId, 'users', claim.approvals_required ?? 1, userIds, ['adjuster']);
    const before = { group: claim.approver_group, userIds: claim.approver_group === 'users' ? await namedApproverIds(trx, claimId) : [] };
    await trx.updateTable('claims').set({ approver_group: 'users' }).where('id', '=', claimId).execute();
    await trx.deleteFrom('claim_approvers').where('claim_id', '=', claimId).execute();
    for (const userId of userIds) await trx.insertInto('claim_approvers').values({ claim_id: claimId, user_id: userId }).execute();
    const removed = await invalidateApprovals(trx, claimId, ctx.now, { exceptUserIds: userIds });
    const names = await trx
      .selectFrom('users')
      .select(['id', 'name'])
      .where('id', 'in', [...userIds, ...before.userIds])
      .execute();
    const nameOf = (id: number) => names.find((n) => n.id === id)?.name ?? `#${id}`;
    await recordAudit(trx, ctx, {
      entityType: 'claim',
      entityId: claimId,
      claimId,
      action: 'claim.reassigned',
      details: {
        from: before.group === 'users' ? before.userIds.map(nameOf) : `all ${before.group}`,
        to: userIds.map(nameOf),
        approvalsInvalidated: removed.length,
      },
    });
    const after = await trx.selectFrom('claims').selectAll().where('id', '=', claimId).executeTakeFirstOrThrow();
    const alreadyApproved = (await validApprovals(trx, after)).map((d) => d.user_id);
    await notifyNeedsApproval(trx, after, { onlyUserIds: userIds.filter((id) => !alreadyApproved.includes(id)) });
  });
}
