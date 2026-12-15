import { sql } from 'kysely';
import { withTransaction, type DbOrTrx, type Trx } from '../../db/db.js';
import type { Claim } from '../../db/types.js';
import { notFound, versionConflict } from '../../lib/errors.js';
import { publishClaimChanged } from '../../realtime/publish.js';
import { actorLabel, type Ctx } from '../context.js';
import { queueClaimChangeEvents, type ClaimChangeEvents } from '../events.js';
import type { ClaimWithPolicyNumber } from './public.js';
import { canViewClaim } from './visibility.js';

/** The claim row plus its linked policy's number (for webhook bodies and API responses). */
export function claimWithPolicyNumber(db: DbOrTrx, claimId: number): Promise<ClaimWithPolicyNumber> {
  return db
    .selectFrom('claims as c')
    .leftJoin('policies as p', 'p.id', 'c.policy_id')
    .selectAll('c')
    .select('p.policy_number as linked_policy_number')
    .where('c.id', '=', claimId)
    .executeTakeFirstOrThrow();
}

/**
 * Every change to a claim goes through here: the claim row is locked (FOR UPDATE, so concurrent
 * requests on any API container serialise), the caller's expected version is checked (optimistic
 * concurrency: a stale version is a 409 and nothing is written), the change runs, the version is
 * bumped, webhook events for the change are queued in the same transaction, and after commit
 * everyone viewing the claim is told.
 */
export async function mutateClaim<T>(
  ctx: Ctx,
  claimId: number,
  expectedVersion: number | undefined,
  fn: (trx: Trx, claim: Claim, events: ClaimChangeEvents) => Promise<T>,
): Promise<{ result: T; claim: Claim }> {
  const out = await withTransaction(async (trx) => {
    const claim = await trx
      .selectFrom('claims')
      .selectAll()
      .where('org_id', '=', ctx.orgId)
      .where('id', '=', claimId)
      .forUpdate()
      .executeTakeFirst();
    if (!claim || !(await canViewClaim(trx, ctx, claim))) throw notFound('Claim');
    if (expectedVersion !== undefined && claim.version !== expectedVersion) throw versionConflict();
    const events: ClaimChangeEvents = {};
    const result = await fn(trx, claim, events);
    await trx
      .updateTable('claims')
      .set({ version: sql`version + 1` })
      .where('id', '=', claimId)
      .execute();
    const after = await claimWithPolicyNumber(trx, claimId);
    await queueClaimChangeEvents(trx, claim, after, events, ctx.now);
    return { result, claim: after as Claim };
  });
  publishClaimChanged({ orgId: ctx.orgId, claimId, version: out.claim.version, actorName: actorLabel(ctx.actor) });
  return out;
}
