import { getDb, withTransaction, type DbOrTrx } from '../db/db.js';
import type { ApprovalRule, ApproverGroup, Priority, RuleCondition } from '../db/types.js';
import { badRequest, notFound, unprocessable } from '../lib/errors.js';
import { evaluateRules } from '../rules/engine.js';
import type { RuleDraft, RuleInput } from '../rules/schema.js';
import { conditionsToSql } from '../rules/sql.js';
import type { EngineRule, RuleFacts } from '../rules/types.js';
import { diff, recordAudit } from './audit.js';
import { claimSummary } from './claims/serialize.js';
import type { Ctx } from './context.js';

export { evaluateRules };

type RuleWithUsers = ApprovalRule & { userIds: number[] };

async function rulesWithUsers(db: DbOrTrx, orgId: number, ruleId?: number): Promise<RuleWithUsers[]> {
  let q = db.selectFrom('approval_rules').selectAll().where('org_id', '=', orgId);
  if (ruleId !== undefined) q = q.where('id', '=', ruleId);
  const rules = await q.orderBy('position').orderBy('id').execute();
  if (!rules.length) return [];
  const users = await db
    .selectFrom('approval_rule_users')
    .select(['rule_id', 'user_id'])
    .where(
      'rule_id',
      'in',
      rules.map((r) => r.id),
    )
    .orderBy('user_id')
    .execute();
  return rules.map((r) => ({ ...r, userIds: users.filter((u) => u.rule_id === r.id).map((u) => u.user_id) }));
}

export function toEngineRule(r: RuleWithUsers): EngineRule {
  return {
    id: r.id,
    name: r.name,
    enabled: r.enabled === 1,
    combinator: r.combinator,
    conditions: r.conditions,
    outcome: r.outcome,
    approvalsRequired: r.approvals_required,
    approverGroup: r.approver_group,
    priority: r.priority,
    denyReason: r.deny_reason,
    userIds: r.userIds,
  };
}

/** The organisation's rules in order, ready for `evaluateRules`. */
export async function loadEngineRules(db: DbOrTrx, orgId: number): Promise<EngineRule[]> {
  return (await rulesWithUsers(db, orgId)).map(toEngineRule);
}

async function userNames(db: DbOrTrx, ids: number[]): Promise<Map<number, string>> {
  if (!ids.length) return new Map();
  const rows = await db.selectFrom('users').select(['id', 'name']).where('id', 'in', ids).execute();
  return new Map(rows.map((r) => [r.id, r.name]));
}

function serialize(r: RuleWithUsers, names: Map<number, string>) {
  return {
    id: r.id,
    name: r.name,
    position: r.position,
    enabled: r.enabled === 1,
    combinator: r.combinator,
    conditions: r.conditions,
    outcome: r.outcome,
    approvalsRequired: r.approvals_required,
    approverGroup: r.approver_group,
    approverUsers: r.userIds.map((id) => ({ id, name: names.get(id) ?? 'Unknown user' })),
    priority: r.priority,
    denyReason: r.deny_reason,
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
  };
}

export type SerializedRule = ReturnType<typeof serialize>;

async function serializeAll(db: DbOrTrx, rules: RuleWithUsers[]): Promise<SerializedRule[]> {
  const names = await userNames(db, [...new Set(rules.flatMap((r) => r.userIds))]);
  return rules.map((r) => serialize(r, names));
}

/** What the audit log records about a rule (names, not just ids). */
function snapshot(r: RuleWithUsers | ResolvedRuleInput, names: Map<number, string>) {
  const isRow = 'approvals_required' in r;
  const userIds = isRow ? r.userIds : r.approverUserIds;
  return {
    name: r.name,
    enabled: isRow ? r.enabled === 1 : r.enabled,
    combinator: r.combinator,
    conditions: r.conditions,
    outcome: r.outcome,
    approvalsRequired: isRow ? r.approvals_required : r.approvalsRequired,
    approverGroup: isRow ? r.approver_group : r.approverGroup,
    approverUsers: userIds.map((id) => names.get(id) ?? `#${id}`),
    priority: r.priority,
    denyReason: isRow ? r.deny_reason : r.denyReason,
  };
}

/**
 * Named approvers must be active Adjusters or Admins of this organisation, and a group must have
 * at least N active people in it — otherwise claims matching the rule could never be approved.
 */
async function checkApprovers(db: DbOrTrx, orgId: number, input: RuleInput): Promise<void> {
  if (input.outcome !== 'require_approval' || !input.approverGroup || !input.approvalsRequired) return;
  await assertApproversPossible(db, orgId, input.approverGroup, input.approvalsRequired, input.approverUserIds);
}

export async function assertApproversPossible(
  db: DbOrTrx,
  orgId: number,
  group: ApproverGroup,
  approvalsRequired: number,
  userIds: number[],
  roles: Array<'adjuster' | 'admin'> = ['adjuster', 'admin'],
): Promise<void> {
  if (group === 'users') {
    const rows = userIds.length
      ? await db
          .selectFrom('users')
          .select('id')
          .where('org_id', '=', orgId)
          .where('active', '=', 1)
          .where('role', 'in', roles)
          .where('id', 'in', userIds)
          .execute()
      : [];
    if (rows.length !== userIds.length) {
      const who = roles.length === 1 ? 'active Adjusters' : 'active Adjusters or Admins';
      throw unprocessable('invalid_approvers', `Approvers must be ${who} in your organisation.`);
    }
    if (userIds.length < approvalsRequired) {
      throw unprocessable('not_enough_approvers', `${approvalsRequired} approvals need at least ${approvalsRequired} different approvers.`);
    }
    return;
  }
  const role = group === 'admins' ? 'admin' : 'adjuster';
  const count = await db
    .selectFrom('users')
    .select((eb) => eb.fn.countAll<number>().as('n'))
    .where('org_id', '=', orgId)
    .where('active', '=', 1)
    .where('role', '=', role)
    .executeTakeFirstOrThrow();
  if (Number(count.n) < approvalsRequired) {
    throw unprocessable(
      'not_enough_approvers',
      `${approvalsRequired} approvals from ${group === 'admins' ? 'Admins' : 'Adjusters'} are needed, but your organisation has only ${Number(count.n)} active ${group === 'admins' ? 'Admin' : 'Adjuster'}${Number(count.n) === 1 ? '' : 's'}.`,
    );
  }
}

export async function listRules(ctx: Ctx) {
  const db = getDb();
  return serializeAll(db, await rulesWithUsers(db, ctx.orgId));
}

async function getRuleOrThrow(db: DbOrTrx, orgId: number, id: number): Promise<RuleWithUsers> {
  const [rule] = await rulesWithUsers(db, orgId, id);
  if (!rule) throw notFound('Rule');
  return rule;
}

export async function getRule(ctx: Ctx, id: number) {
  const db = getDb();
  return (await serializeAll(db, [await getRuleOrThrow(db, ctx.orgId, id)]))[0];
}

type ResolvedRuleInput = RuleInput & { enabled: boolean };

function ruleRow(input: ResolvedRuleInput) {
  return {
    name: input.name,
    enabled: input.enabled ? 1 : 0,
    combinator: input.combinator,
    conditions: JSON.stringify(input.conditions),
    outcome: input.outcome,
    approvals_required: input.approvalsRequired,
    approver_group: input.approverGroup,
    priority: input.priority as Priority | null,
    deny_reason: input.denyReason,
  };
}

export async function createRule(ctx: Ctx, raw: RuleInput) {
  const input: ResolvedRuleInput = { ...raw, enabled: raw.enabled ?? true };
  const id = await withTransaction(async (trx) => {
    await checkApprovers(trx, ctx.orgId, input);
    // Lock the org's rules so two Admins adding at once don't take the same position.
    const rows = await trx.selectFrom('approval_rules').select('position').where('org_id', '=', ctx.orgId).forUpdate().execute();
    const position = rows.reduce((max, r) => Math.max(max, r.position), 0) + 1;
    const res = await trx
      .insertInto('approval_rules')
      .values({ org_id: ctx.orgId, position, ...ruleRow(input) })
      .executeTakeFirstOrThrow();
    const ruleId = Number(res.insertId);
    for (const userId of input.approverUserIds) await trx.insertInto('approval_rule_users').values({ rule_id: ruleId, user_id: userId }).execute();
    const names = await userNames(trx, input.approverUserIds);
    await recordAudit(trx, ctx, { entityType: 'rule', entityId: ruleId, action: 'rule.created', details: { rule: snapshot(input, names) } });
    return ruleId;
  });
  return getRule(ctx, id);
}

export async function updateRule(ctx: Ctx, id: number, raw: RuleInput) {
  await withTransaction(async (trx) => {
    const before = await getRuleOrThrow(trx, ctx.orgId, id);
    // Leaving `enabled` out keeps the rule on or off as it was.
    const input: ResolvedRuleInput = { ...raw, enabled: raw.enabled ?? before.enabled === 1 };
    await checkApprovers(trx, ctx.orgId, input);
    await trx.updateTable('approval_rules').set(ruleRow(input)).where('id', '=', id).execute();
    await trx.deleteFrom('approval_rule_users').where('rule_id', '=', id).execute();
    for (const userId of input.approverUserIds) await trx.insertInto('approval_rule_users').values({ rule_id: id, user_id: userId }).execute();
    const names = await userNames(trx, [...new Set([...before.userIds, ...input.approverUserIds])]);
    const changes = diff(snapshot(before, names), snapshot(input, names));
    if (Object.keys(changes).length) {
      await recordAudit(trx, ctx, { entityType: 'rule', entityId: id, action: 'rule.updated', details: { name: input.name, changes } });
    }
  });
  return getRule(ctx, id);
}

export async function setRuleEnabled(ctx: Ctx, id: number, enabled: boolean) {
  await withTransaction(async (trx) => {
    const before = await getRuleOrThrow(trx, ctx.orgId, id);
    if ((before.enabled === 1) === enabled) return;
    await trx.updateTable('approval_rules').set({ enabled: enabled ? 1 : 0 }).where('id', '=', id).execute();
    await recordAudit(trx, ctx, { entityType: 'rule', entityId: id, action: enabled ? 'rule.enabled' : 'rule.disabled', details: { name: before.name } });
  });
  return getRule(ctx, id);
}

export async function deleteRule(ctx: Ctx, id: number): Promise<void> {
  await withTransaction(async (trx) => {
    const before = await getRuleOrThrow(trx, ctx.orgId, id);
    const names = await userNames(trx, before.userIds);
    // Claims keep the deciding rule's name, so deleting a rule doesn't change their history.
    await trx.deleteFrom('approval_rules').where('id', '=', id).execute();
    const rest = await trx.selectFrom('approval_rules').select('id').where('org_id', '=', ctx.orgId).orderBy('position').orderBy('id').execute();
    for (const [i, r] of rest.entries()) await trx.updateTable('approval_rules').set({ position: i + 1 }).where('id', '=', r.id).execute();
    await recordAudit(trx, ctx, { entityType: 'rule', entityId: id, action: 'rule.deleted', details: { rule: snapshot(before, names) } });
  });
}

/** Sets the order: `ids` must list every rule of the organisation exactly once. */
export async function reorderRules(ctx: Ctx, ids: number[]) {
  await withTransaction(async (trx) => {
    const rules = await trx
      .selectFrom('approval_rules')
      .select(['id', 'name', 'position'])
      .where('org_id', '=', ctx.orgId)
      .orderBy('position')
      .orderBy('id')
      .forUpdate()
      .execute();
    const known = new Set(rules.map((r) => r.id));
    if (ids.length !== rules.length || new Set(ids).size !== ids.length || !ids.every((id) => known.has(id))) {
      throw badRequest('List every rule exactly once, in the new order.');
    }
    const byId = new Map(rules.map((r) => [r.id, r]));
    for (const [i, id] of ids.entries()) {
      if (byId.get(id)!.position !== i + 1) await trx.updateTable('approval_rules').set({ position: i + 1 }).where('id', '=', id).execute();
    }
    await recordAudit(trx, ctx, {
      entityType: 'rule',
      action: 'rule.reordered',
      details: { from: rules.map((r) => r.name), to: ids.map((id) => byId.get(id)!.name) },
    });
  });
  return listRules(ctx);
}

/** How many of the organisation's existing claims a draft rule's conditions match, and the first 50. */
export async function previewRule(ctx: Ctx, draft: RuleDraft) {
  const db = getDb();
  const base = db
    .selectFrom('claims as c')
    .leftJoin('policies as p', 'p.id', 'c.policy_id')
    .where('c.org_id', '=', ctx.orgId)
    .where(conditionsToSql(draft.conditions as RuleCondition[], draft.combinator));
  const [count, rows] = await Promise.all([
    base.select((eb) => eb.fn.countAll<number>().as('n')).executeTakeFirstOrThrow(),
    base
      .selectAll('c')
      .select('p.policy_number as linked_policy_number')
      .orderBy('c.received_at', 'desc')
      .orderBy('c.id', 'desc')
      .limit(50)
      .execute(),
  ]);
  return { total: Number(count.n), matches: rows.map((r) => claimSummary(r, ctx.now)) };
}

export type { RuleFacts };
