import type { ExpressionBuilder, SelectQueryBuilder } from 'kysely';
import { getDb, type DbOrTrx } from '../../db/db.js';
import type { ApproverGroup, Claim, Database, Role } from '../../db/types.js';
import type { Ctx, SessionUser } from '../context.js';

export function groupForRole(role: Role): ApproverGroup | null {
  return role === 'adjuster' ? 'adjusters' : role === 'admin' ? 'admins' : null;
}

/** Is the user in the claim's approver group (by role, or named)? */
export function inApproverGroup(claim: Pick<Claim, 'approver_group'>, user: { id: number; role: Role }, namedApproverIds: number[]): boolean {
  if (!claim.approver_group) return false;
  if (claim.approver_group === 'users') return namedApproverIds.includes(user.id);
  return claim.approver_group === groupForRole(user.role);
}

type ClaimQuery<O> = SelectQueryBuilder<Database, 'claims as c' | any, O>;

/**
 * Adjusters see only the claims waiting for them (in assessment, in their approver group, not
 * acknowledged by them) and the ones they have decided (approved, denied or asked about).
 * Handlers and Admins see every claim in their organisation.
 */
export function visibilityFilter(user: SessionUser) {
  return (eb: ExpressionBuilder<Database & { c: Database['claims'] }, any>) => {
    if (user.role !== 'adjuster') return eb.val(true);
    return eb.or([
      eb.and([
        eb('c.state', '=', 'in_assessment'),
        eb.or([eb('c.acknowledged_by_user_id', 'is', null), eb('c.acknowledged_by_user_id', '!=', user.id)]),
        eb.or([
          eb('c.approver_group', '=', 'adjusters'),
          eb.and([
            eb('c.approver_group', '=', 'users'),
            eb.exists(
              eb
                .selectFrom('claim_approvers as ca')
                .select('ca.claim_id')
                .whereRef('ca.claim_id', '=', 'c.id')
                .where('ca.user_id', '=', user.id),
            ),
          ]),
        ]),
      ]),
      // IN (…) rather than a correlated EXISTS: MySQL reads the person's decisions once instead of once per claim.
      eb('c.id', 'in', eb.selectFrom('claim_decisions as d').select('d.claim_id').where('d.user_id', '=', user.id)),
    ]);
  };
}

export function applyVisibility<O>(qb: ClaimQuery<O>, ctx: Ctx): ClaimQuery<O> {
  if (ctx.actor.kind !== 'user' || ctx.actor.user.role !== 'adjuster') return qb;
  return qb.where(visibilityFilter(ctx.actor.user) as any);
}

export async function namedApproverIds(db: DbOrTrx, claimId: number): Promise<number[]> {
  const rows = await db.selectFrom('claim_approvers').select('user_id').where('claim_id', '=', claimId).execute();
  return rows.map((r) => r.user_id);
}

/** Single-claim version of the visibility rule (API keys and the system see everything in the org). */
export async function canViewClaim(db: DbOrTrx, ctx: Ctx, claim: Claim): Promise<boolean> {
  if (ctx.actor.kind !== 'user' || ctx.actor.user.role !== 'adjuster') return true;
  const user = ctx.actor.user;
  if (claim.state === 'in_assessment' && claim.acknowledged_by_user_id !== user.id) {
    if (inApproverGroup(claim, user, await namedApproverIds(db, claim.id))) return true;
  }
  const decided = await db
    .selectFrom('claim_decisions')
    .select('id')
    .where('claim_id', '=', claim.id)
    .where('user_id', '=', user.id)
    .executeTakeFirst();
  return Boolean(decided);
}

export async function getClaimRow(orgId: number, id: number, db: DbOrTrx = getDb()): Promise<Claim | undefined> {
  return db.selectFrom('claims').selectAll().where('org_id', '=', orgId).where('id', '=', id).executeTakeFirst();
}
