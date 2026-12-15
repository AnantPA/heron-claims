import { DateTime } from 'luxon';
import { withTransaction } from '../db/db.js';
import { recordAudit } from '../services/audit.js';
import { systemCtx } from '../services/context.js';
import { overdueEmail, queueEmails, type Recipient } from '../services/notifications.js';

export function formatLocal(instant: Date, timezone: string): string {
  return `${DateTime.fromJSDate(instant, { zone: timezone }).toFormat('ccc d LLL yyyy, HH:mm')} (${timezone})`;
}

/**
 * Finds Reported claims whose acknowledgement deadline has passed and that haven't been flagged,
 * emails every active Admin of the claim's organisation once, and flags the claim. Rows are locked
 * with SKIP LOCKED, so several workers can scan at once without emailing twice.
 */
export async function scanOverdue(now: Date = new Date(), batchSize = 500): Promise<number> {
  let total = 0;
  for (;;) {
    const flagged = await withTransaction(async (trx) => {
      const claims = await trx
        .selectFrom('claims')
        .selectAll()
        .where('state', '=', 'reported')
        .where('overdue_notified_at', 'is', null)
        .where('ack_deadline_at', '<', now)
        .orderBy('ack_deadline_at')
        .limit(batchSize)
        .forUpdate()
        .skipLocked()
        .execute();
      if (!claims.length) return 0;
      const orgIds = [...new Set(claims.map((c) => c.org_id))];
      const orgs = await trx.selectFrom('organisations').select(['id', 'currency', 'timezone']).where('id', 'in', orgIds).execute();
      const admins = await trx
        .selectFrom('users')
        .select(['id', 'org_id', 'email', 'name'])
        .where('org_id', 'in', orgIds)
        .where('role', '=', 'admin')
        .where('active', '=', 1)
        .orderBy('id')
        .execute();
      for (const claim of claims) {
        const org = orgs.find((o) => o.id === claim.org_id)!;
        const to: Recipient[] = admins.filter((a) => a.org_id === claim.org_id);
        await queueEmails(trx, to, (r) => overdueEmail(r, claim, org.currency, formatLocal(claim.ack_deadline_at, org.timezone)));
        await recordAudit(trx, systemCtx(claim.org_id, now), {
          entityType: 'claim',
          entityId: claim.id,
          claimId: claim.id,
          action: 'claim.overdue',
          details: { deadline: claim.ack_deadline_at.toISOString(), adminsEmailed: to.length },
        });
      }
      await trx
        .updateTable('claims')
        .set({ overdue_notified_at: now })
        .where(
          'id',
          'in',
          claims.map((c) => c.id),
        )
        .execute();
      return claims.length;
    });
    total += flagged;
    if (flagged < batchSize) return total;
  }
}
