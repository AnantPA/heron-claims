import { sql } from 'kysely';
import { getDb } from '../../db/db.js';
import type { Claim, ClaimState, LossType } from '../../db/types.js';
import { notFound } from '../../lib/errors.js';
import { fromMinor, toMinor } from '../../lib/money.js';
import type { Ctx, SessionUser } from '../context.js';
import { getPolicy, serializePolicy } from '../policies.js';
import { allowedActions } from './permissions.js';
import { claimSummary, claimValues, editedFields, iso, isOverdue, money } from './serialize.js';
import { applyVisibility, canViewClaim, getClaimRow, groupForRole, namedApproverIds } from './visibility.js';

export const SORTS = {
  receivedAt: 'c.received_at',
  ackDeadlineAt: 'c.ack_deadline_at',
  amountClaimed: 'c.amount_claimed',
  priority: 'c.priority',
  state: 'c.state',
  reference: 'c.number',
  incidentDate: 'c.incident_date',
  updatedAt: 'c.updated_at',
} as const;
export type SortKey = keyof typeof SORTS;

export interface ClaimFilters {
  states?: ClaimState[];
  approverId?: number;
  lossTypes?: LossType[];
  policyId?: number;
  /** Received date range (YYYY-MM-DD, organisation timezone), inclusive. */
  receivedFrom?: string;
  receivedTo?: string;
  sort?: SortKey;
  dir?: 'asc' | 'desc';
}

/** Base query for "claims this viewer can see, matching these filters" (shared by list and CSV export). */
export async function filteredClaimsQuery(ctx: Ctx, f: ClaimFilters) {
  let q = getDb()
    .selectFrom('claims as c')
    .leftJoin('policies as p', 'p.id', 'c.policy_id')
    .where('c.org_id', '=', ctx.orgId);
  q = applyVisibility(q, ctx);
  if (f.states?.length) q = q.where('c.state', 'in', f.states);
  if (f.lossTypes?.length) q = q.where('c.loss_type', 'in', f.lossTypes);
  if (f.policyId) q = q.where('c.policy_id', '=', f.policyId);
  if (f.receivedFrom) q = q.where('c.received_date', '>=', f.receivedFrom);
  if (f.receivedTo) q = q.where('c.received_date', '<=', f.receivedTo);
  if (f.approverId) {
    const approver = await getDb()
      .selectFrom('users')
      .select(['id', 'role'])
      .where('org_id', '=', ctx.orgId)
      .where('id', '=', f.approverId)
      .executeTakeFirst();
    if (!approver) return q.where(sql<boolean>`FALSE`);
    const group = groupForRole(approver.role);
    // Claims the person has approved, or that are currently waiting for their approval.
    q = q.where((eb) =>
      eb.or([
        eb(
          'c.id',
          'in',
          eb.selectFrom('claim_decisions as ad').select('ad.claim_id').where('ad.user_id', '=', approver.id).where('ad.kind', '=', 'approve'),
        ),
        eb.and([
          eb('c.state', '=', 'in_assessment'),
          eb.or([eb('c.acknowledged_by_user_id', 'is', null), eb('c.acknowledged_by_user_id', '!=', approver.id)]),
          eb.or([
            ...(group ? [eb('c.approver_group', '=', group)] : []),
            eb.and([
              eb('c.approver_group', '=', 'users'),
              eb.exists(
                eb
                  .selectFrom('claim_approvers as aa')
                  .select('aa.claim_id')
                  .whereRef('aa.claim_id', '=', 'c.id')
                  .where('aa.user_id', '=', approver.id),
              ),
            ]),
          ]),
        ]),
      ]),
    );
  }
  return q;
}

export async function listClaims(ctx: Ctx, f: ClaimFilters, page: number, pageSize: number) {
  const base = await filteredClaimsQuery(ctx, f);
  const sortCol = SORTS[f.sort ?? 'receivedAt'];
  const dir = f.dir ?? 'desc';
  const [rows, count] = await Promise.all([
    base
      .selectAll('c')
      .select('p.policy_number as linked_policy_number')
      .orderBy(sortCol, dir)
      .orderBy('c.id', dir)
      .limit(pageSize)
      .offset((page - 1) * pageSize)
      .execute(),
    base.select(sql<number>`COUNT(*)`.as('n')).executeTakeFirstOrThrow(),
  ]);
  return { items: rows.map((r) => claimSummary(r as any, ctx.now)), total: Number(count.n), page, pageSize };
}

/** The claim if this viewer may see it, else 404 (never reveals that it exists). */
export async function getVisibleClaim(ctx: Ctx, id: number): Promise<Claim> {
  const claim = await getClaimRow(ctx.orgId, id);
  if (!claim || !(await canViewClaim(getDb(), ctx, claim))) throw notFound('Claim');
  return claim;
}

async function userNames(orgId: number): Promise<Map<number, string>> {
  const rows = await getDb().selectFrom('users').select(['id', 'name']).where('org_id', '=', orgId).execute();
  return new Map(rows.map((u) => [u.id, u.name]));
}

/** Everything the claim detail page shows. */
export async function getClaimDetail(ctx: Ctx, id: number) {
  const claim = await getVisibleClaim(ctx, id);
  const db = getDb();
  const [names, approverIds, decisions, messages, payments, comments, policy, suggested, apiKey] = await Promise.all([
    userNames(ctx.orgId),
    namedApproverIds(db, claim.id),
    db.selectFrom('claim_decisions').selectAll().where('claim_id', '=', claim.id).orderBy('created_at').orderBy('id').execute(),
    db.selectFrom('claim_messages').selectAll().where('claim_id', '=', claim.id).orderBy('created_at').orderBy('id').execute(),
    db.selectFrom('payments').selectAll().where('claim_id', '=', claim.id).orderBy('payment_date').orderBy('id').execute(),
    db.selectFrom('claim_comments').selectAll().where('claim_id', '=', claim.id).orderBy('created_at').orderBy('id').execute(),
    claim.policy_id ? getPolicy(ctx.orgId, claim.policy_id) : Promise.resolve(null),
    claim.suggested_policy_id && !claim.policy_id
      ? db
          .selectFrom('policies')
          .select(['id', 'policy_number', 'policyholder_name'])
          .where('org_id', '=', ctx.orgId)
          .where('id', '=', claim.suggested_policy_id)
          .executeTakeFirst()
      : Promise.resolve(undefined),
    claim.created_by_api_key_id
      ? db.selectFrom('api_keys').select(['id', 'name', 'prefix']).where('id', '=', claim.created_by_api_key_id).executeTakeFirst()
      : Promise.resolve(undefined),
  ]);
  const mentionRows = comments.length
    ? await db
        .selectFrom('claim_comment_mentions')
        .selectAll()
        .where(
          'comment_id',
          'in',
          comments.map((c) => c.id),
        )
        .execute()
    : [];
  const paymentKeyIds = [...new Set(payments.map((p) => p.created_by_api_key_id).filter((x): x is number => x !== null))];
  const paymentKeys = paymentKeyIds.length
    ? await db.selectFrom('api_keys').select(['id', 'name', 'prefix']).where('id', 'in', paymentKeyIds).execute()
    : [];
  const keyLabel = (id: number) => {
    const k = paymentKeys.find((x) => x.id === id);
    return k ? `API key "${k.name}" (${k.prefix}…)` : 'API key';
  };
  const name = (uid: number | null) => (uid ? (names.get(uid) ?? 'Unknown user') : null);
  const person = (uid: number | null) => (uid ? { id: uid, name: name(uid)! } : null);

  const validApprovals = decisions.filter(
    (d) => d.kind === 'approve' && !d.invalidated_at && d.settlement_revision === claim.settlement_revision,
  );
  const user: SessionUser | null = ctx.actor.kind === 'user' ? ctx.actor.user : null;
  const payable = claim.amount_payable === null ? null : toMinor(claim.amount_payable);

  return {
    ...claimSummary(claim, ctx.now),
    overdue: isOverdue(claim, ctx.now),
    acknowledgedBy: person(claim.acknowledged_by_user_id),
    document: { name: claim.document_name, size: claim.document_size },
    processingError: claim.processing_error,
    values: claimValues(claim),
    extraction: claim.extraction,
    edited: editedFields(claim),
    policy: policy ? serializePolicy(policy, ctx.actor) : null,
    suggestedPolicy: suggested ? { id: suggested.id, policyNumber: suggested.policy_number, policyholderName: suggested.policyholder_name } : null,
    createdBy: apiKey
      ? { type: 'api_key' as const, label: `API key "${apiKey.name}" (${apiKey.prefix}…)` }
      : { type: 'user' as const, label: name(claim.created_by_user_id) ?? 'Unknown' },
    approval: claim.approver_group
      ? {
          ruleId: claim.approval_rule_id,
          ruleName: claim.approval_rule_name,
          approvalsRequired: claim.approvals_required,
          group: claim.approver_group,
          priority: claim.priority,
          approvers: approverIds.map((uid) => person(uid)!),
          approvals: validApprovals.map((d) => ({ user: person(d.user_id), amount: money(d.settlement_amount), createdAt: iso(d.created_at) })),
          approvalsGiven: validApprovals.length,
        }
      : null,
    amountOutstanding: payable === null ? null : fromMinor(Math.max(0, payable - toMinor(claim.amount_paid))),
    denialReason: claim.denial_reason,
    deniedAt: iso(claim.denied_at),
    deniedBy: claim.state === 'denied' ? (person(claim.denied_by_user_id) ?? { id: null, name: `Rule: ${claim.approval_rule_name ?? 'automatic'}` }) : null,
    approvedAt: iso(claim.approved_at),
    settledAt: iso(claim.settled_at),
    decisions: decisions.map((d) => ({
      id: d.id,
      kind: d.kind,
      user: person(d.user_id),
      amount: money(d.settlement_amount),
      comment: d.comment,
      createdAt: iso(d.created_at),
      counts: d.kind === 'approve' && !d.invalidated_at && d.settlement_revision === claim.settlement_revision,
      invalidatedAt: iso(d.invalidated_at),
    })),
    messages: messages.map((m) => ({ id: m.id, kind: m.kind, user: person(m.user_id), body: m.body, createdAt: iso(m.created_at) })),
    payments: payments.map((p) => ({
      id: p.id,
      amount: money(p.amount),
      date: p.payment_date,
      reference: p.reference,
      recordedBy: p.created_by_user_id ? name(p.created_by_user_id) : keyLabel(p.created_by_api_key_id!),
      createdAt: iso(p.created_at),
    })),
    comments: comments.map((c) => ({
      id: c.id,
      user: person(c.user_id),
      body: c.body,
      mentions: mentionRows.filter((m) => m.comment_id === c.id).map((m) => person(m.user_id)),
      createdAt: iso(c.created_at),
    })),
    allowedActions: user
      ? allowedActions(claim, user, {
          namedApproverIds: approverIds,
          approvedCurrentAmount: validApprovals.some((d) => d.user_id === user.id),
        })
      : [],
  };
}

export async function listProcessingFailures(ctx: Ctx) {
  const rows = await getDb()
    .selectFrom('claims')
    .selectAll()
    .where('org_id', '=', ctx.orgId)
    .where('processing_status', '=', 'failed')
    .orderBy('received_at', 'desc')
    .limit(500)
    .execute();
  return rows.map((c) => ({
    id: c.id,
    reference: c.reference,
    state: c.state,
    receivedAt: iso(c.received_at),
    documentName: c.document_name,
    processingError: c.processing_error,
    updatedAt: iso(c.updated_at),
  }));
}
