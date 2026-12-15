import { randomUUID } from 'node:crypto';
import type { DbOrTrx } from '../db/db.js';
import type { Claim, ClaimState, Payment, WebhookEventType } from '../db/types.js';
import { toPublicClaim, toPublicPayment, type ClaimWithPolicyNumber } from './claims/public.js';
import { enqueueJob } from './jobs.js';

export interface WebhookEventBody {
  id: string;
  type: WebhookEventType;
  createdAt: string;
  data: {
    claim: ReturnType<typeof toPublicClaim>;
    previousState?: ClaimState;
    newState?: ClaimState;
    payment?: ReturnType<typeof toPublicPayment>;
  };
}

/** What a claim change wants announced beyond what the before/after rows show. */
export interface ClaimChangeEvents {
  payment?: Payment;
}

/**
 * Creates a delivery row and a delivery job for every enabled webhook in the organisation that
 * subscribes to the event. Runs in the change's transaction, so an event is delivered if and only
 * if the change commits.
 */
export async function queueWebhookEvent(
  db: DbOrTrx,
  orgId: number,
  type: WebhookEventType,
  data: WebhookEventBody['data'],
  now: Date,
): Promise<number> {
  const hooks = await db.selectFrom('webhooks').select(['id', 'events']).where('org_id', '=', orgId).where('enabled', '=', 1).execute();
  const subscribed = hooks.filter((h) => (h.events as WebhookEventType[]).includes(type));
  if (!subscribed.length) return 0;
  const body: WebhookEventBody = { id: randomUUID(), type, createdAt: now.toISOString(), data };
  for (const hook of subscribed) {
    const res = await db
      .insertInto('webhook_deliveries')
      .values({
        webhook_id: hook.id,
        org_id: orgId,
        event_id: body.id,
        event_type: type,
        payload: JSON.stringify(body),
        created_at: now,
      })
      .executeTakeFirstOrThrow();
    await enqueueJob(db, 'deliver_webhook', { deliveryId: Number(res.insertId) });
  }
  return subscribed.length;
}

/**
 * Webhook events implied by a claim change: `claim.payment_recorded` when a payment was added,
 * `claim.status_changed` when the state moved, and `claim.approved` when it became approved.
 */
export async function queueClaimChangeEvents(
  db: DbOrTrx,
  before: Claim,
  after: ClaimWithPolicyNumber,
  events: ClaimChangeEvents,
  now: Date,
): Promise<void> {
  const claim = toPublicClaim(after, now);
  if (events.payment) {
    await queueWebhookEvent(db, after.org_id, 'claim.payment_recorded', { claim, payment: toPublicPayment(events.payment) }, now);
  }
  if (before.state !== after.state) {
    await queueWebhookEvent(db, after.org_id, 'claim.status_changed', { claim, previousState: before.state, newState: after.state }, now);
    if (after.state === 'approved') await queueWebhookEvent(db, after.org_id, 'claim.approved', { claim }, now);
  }
}
