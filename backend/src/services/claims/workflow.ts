import type { Trx } from '../../db/db.js';
import type { Claim } from '../../db/types.js';
import { conflict, forbidden, invalidState, unprocessable } from '../../lib/errors.js';
import { toMinor } from '../../lib/money.js';
import { daysBetween } from '../../lib/time.js';
import { evaluateRules } from '../../rules/engine.js';
import type { Decision } from '../../rules/types.js';
import { recordAudit } from '../audit.js';
import { requireUserActor, type Ctx } from '../context.js';
import { notifyDenied, notifyInformationRequested, notifyNeedsApproval } from '../notifications.js';
import { getPolicy } from '../policies.js';
import { loadEngineRules } from '../rules.js';
import { mutateClaim } from './mutate.js';
import { readingDone } from './permissions.js';
import { inApproverGroup, namedApproverIds } from './visibility.js';

const REQUIRED: Array<[keyof Claim, string]> = [
  ['policy_id', 'policy'],
  ['incident_date', 'incidentDate'],
  ['amount_claimed', 'amountClaimed'],
  ['loss_type', 'lossType'],
];

const LABELS: Record<string, string> = {
  policy: 'a linked policy',
  incidentDate: 'the date of incident',
  amountClaimed: 'the amount claimed',
  lossType: 'the type of loss',
};

/** The rules need a policy (for cover type), the incident date, the amount and the type of loss. */
function assertReadyForRules(claim: Claim): void {
  if (!readingDone(claim)) throw conflict('processing_in_progress', 'The form is still being read. Try again in a moment.');
  const missing = REQUIRED.filter(([col]) => claim[col] === null).map(([, name]) => name);
  if (missing.length) {
    throw unprocessable('missing_values', `Add ${missing.map((m) => LABELS[m]).join(', ')} first.`, { missing });
  }
}

function requireHandlerOrAdmin(ctx: Ctx) {
  const user = requireUserActor(ctx);
  if (user.role !== 'handler' && user.role !== 'admin') throw forbidden();
  return user;
}

/** Approvals that still count: not invalidated and given for the current settlement amount. */
export function validApprovals(trx: Trx, claim: Pick<Claim, 'id' | 'settlement_revision'>) {
  return trx
    .selectFrom('claim_decisions')
    .selectAll()
    .where('claim_id', '=', claim.id)
    .where('kind', '=', 'approve')
    .where('invalidated_at', 'is', null)
    .where('settlement_revision', '=', claim.settlement_revision)
    .execute();
}

/** Marks approvals as no longer counting (all of them, or those by `userIds`). Returns who lost one. */
export async function invalidateApprovals(trx: Trx, claimId: number, now: Date, opts: { exceptUserIds?: number[] } = {}): Promise<number[]> {
  let q = trx
    .selectFrom('claim_decisions')
    .select(['id', 'user_id'])
    .where('claim_id', '=', claimId)
    .where('kind', '=', 'approve')
    .where('invalidated_at', 'is', null);
  if (opts.exceptUserIds?.length) q = q.where('user_id', 'not in', opts.exceptUserIds);
  const rows = await q.execute();
  if (!rows.length) return [];
  await trx
    .updateTable('claim_decisions')
    .set({ invalidated_at: now })
    .where(
      'id',
      'in',
      rows.map((r) => r.id),
    )
    .execute();
  return [...new Set(rows.map((r) => r.user_id))];
}

/** The approver group check shared by every assessment action. */
export async function assertApprover(trx: Trx, ctx: Ctx, claim: Claim) {
  const user = requireUserActor(ctx);
  if (!inApproverGroup(claim, user, await namedApproverIds(trx, claim.id))) {
    throw forbidden('You are not one of the approvers for this claim.', 'not_in_approver_group');
  }
  return user;
}

async function reload(trx: Trx, id: number): Promise<Claim> {
  return trx.selectFrom('claims').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
}

/**
 * Checks the organisation's rules against the claim and moves it on: to In assessment with the
 * deciding rule's approval requirement (approvers emailed), or to Denied with the rule's reason
 * (the acknowledger emailed). Used on acknowledgement and when a claim comes back from
 * Information requested.
 */
async function applyRules(trx: Trx, ctx: Ctx, claim: Claim): Promise<Decision> {
  const policy = await getPolicy(ctx.orgId, claim.policy_id!, trx);
  const decision = evaluateRules(await loadEngineRules(trx, ctx.orgId), {
    amountClaimed: toMinor(claim.amount_claimed!),
    lossType: claim.loss_type,
    coverType: policy.cover_type,
    daysFromIncident: daysBetween(claim.incident_date!, claim.received_date),
  });
  await trx.deleteFrom('claim_approvers').where('claim_id', '=', claim.id).execute();
  if (decision.kind === 'deny') {
    await trx
      .updateTable('claims')
      .set({
        state: 'denied',
        approval_rule_id: decision.ruleId,
        approval_rule_name: decision.ruleName,
        approvals_required: null,
        approver_group: null,
        priority: null,
        denial_reason: decision.reason,
        denied_at: ctx.now,
        denied_by_user_id: null,
      })
      .where('id', '=', claim.id)
      .execute();
    await recordAudit(trx, ctx, {
      entityType: 'claim',
      entityId: claim.id,
      claimId: claim.id,
      action: 'claim.denied',
      details: { automatic: true, rule: decision.ruleName, reason: decision.reason },
    });
    await notifyDenied(trx, await reload(trx, claim.id), decision.reason, `the approval rule "${decision.ruleName}"`);
    return decision;
  }
  await trx
    .updateTable('claims')
    .set({
      state: 'in_assessment',
      approval_rule_id: decision.ruleId,
      approval_rule_name: decision.ruleName,
      approvals_required: decision.approvalsRequired,
      approver_group: decision.group,
      priority: decision.priority,
    })
    .where('id', '=', claim.id)
    .execute();
  for (const userId of decision.userIds) await trx.insertInto('claim_approvers').values({ claim_id: claim.id, user_id: userId }).execute();
  await recordAudit(trx, ctx, {
    entityType: 'claim',
    entityId: claim.id,
    claimId: claim.id,
    action: 'claim.assessment_started',
    details: {
      rule: decision.ruleName,
      approvalsRequired: decision.approvalsRequired,
      approverGroup: decision.group,
      approverUserIds: decision.userIds,
      priority: decision.priority,
    },
  });
  await notifyNeedsApproval(trx, await reload(trx, claim.id));
  return decision;
}

/** Handler/Admin acknowledges a Reported claim; the approval rules decide what happens next. */
export async function acknowledge(ctx: Ctx, claimId: number, input: { version: number }) {
  const user = requireHandlerOrAdmin(ctx);
  return mutateClaim(ctx, claimId, input.version, async (trx, claim) => {
    if (claim.state !== 'reported') throw invalidState('acknowledge', claim.state);
    assertReadyForRules(claim);
    const onTime = ctx.now.getTime() <= claim.ack_deadline_at.getTime();
    await trx.updateTable('claims').set({ acknowledged_by_user_id: user.id, acknowledged_at: ctx.now }).where('id', '=', claimId).execute();
    await recordAudit(trx, ctx, { entityType: 'claim', entityId: claimId, claimId, action: 'claim.acknowledged', details: { onTime } });
    return applyRules(trx, ctx, { ...claim, acknowledged_by_user_id: user.id, acknowledged_at: ctx.now });
  });
}

/** An approver denies the claim with a reason. Final. */
export async function deny(ctx: Ctx, claimId: number, input: { version: number; reason: string }) {
  return mutateClaim(ctx, claimId, input.version, async (trx, claim) => {
    if (claim.state !== 'in_assessment') throw invalidState('deny', claim.state);
    const user = await assertApprover(trx, ctx, claim);
    await trx
      .insertInto('claim_decisions')
      .values({ claim_id: claimId, user_id: user.id, kind: 'deny', comment: input.reason, created_at: ctx.now })
      .execute();
    await trx
      .updateTable('claims')
      .set({ state: 'denied', denial_reason: input.reason, denied_at: ctx.now, denied_by_user_id: user.id })
      .where('id', '=', claimId)
      .execute();
    await recordAudit(trx, ctx, { entityType: 'claim', entityId: claimId, claimId, action: 'claim.denied', details: { reason: input.reason } });
    await notifyDenied(trx, await reload(trx, claimId), input.reason, user.name);
  });
}

/** An approver asks the Handler a question; the claim waits in Information requested. */
export async function requestInformation(ctx: Ctx, claimId: number, input: { version: number; question: string }) {
  return mutateClaim(ctx, claimId, input.version, async (trx, claim) => {
    if (claim.state !== 'in_assessment') throw invalidState('request information on', claim.state);
    const user = await assertApprover(trx, ctx, claim);
    await trx
      .insertInto('claim_decisions')
      .values({ claim_id: claimId, user_id: user.id, kind: 'request_info', comment: input.question, created_at: ctx.now })
      .execute();
    await trx
      .insertInto('claim_messages')
      .values({ claim_id: claimId, kind: 'question', user_id: user.id, body: input.question, created_at: ctx.now })
      .execute();
    await trx.updateTable('claims').set({ state: 'information_requested' }).where('id', '=', claimId).execute();
    await recordAudit(trx, ctx, {
      entityType: 'claim',
      entityId: claimId,
      claimId,
      action: 'claim.information_requested',
      details: { question: input.question },
    });
    await notifyInformationRequested(trx, await reload(trx, claimId), input.question, user.name);
  });
}

/**
 * Handler/Admin answers and sends the claim back. Approvals given before the question no longer
 * count, and the rules are checked again (the values may have been corrected meanwhile).
 */
export async function respond(ctx: Ctx, claimId: number, input: { version: number; answer: string }) {
  const user = requireHandlerOrAdmin(ctx);
  return mutateClaim(ctx, claimId, input.version, async (trx, claim) => {
    if (claim.state !== 'information_requested') throw invalidState('answer', claim.state);
    assertReadyForRules(claim);
    await trx
      .insertInto('claim_messages')
      .values({ claim_id: claimId, kind: 'answer', user_id: user.id, body: input.answer, created_at: ctx.now })
      .execute();
    const invalidated = await invalidateApprovals(trx, claimId, ctx.now);
    await recordAudit(trx, ctx, {
      entityType: 'claim',
      entityId: claimId,
      claimId,
      action: 'claim.information_provided',
      details: { answer: input.answer, approvalsInvalidated: invalidated.length },
    });
    return applyRules(trx, ctx, claim);
  });
}
