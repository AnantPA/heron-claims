import { conflict, forbidden, invalidState, unprocessable } from '../../lib/errors.js';
import { fromMinor, toMinor } from '../../lib/money.js';
import { localDate } from '../../lib/time.js';
import { recordAudit } from '../audit.js';
import type { Ctx } from '../context.js';
import { mutateClaim } from './mutate.js';

/** Admins (in the app) and read-write API keys record payments. */
function assertCanPay(ctx: Ctx): void {
  if (ctx.actor.kind === 'user' && ctx.actor.user.role === 'admin') return;
  if (ctx.actor.kind === 'api_key' && ctx.actor.apiKey.access === 'read_write') return;
  throw forbidden('Only Admins and read-write API keys can record payments.');
}

export interface PaymentInput {
  /** Optional for the public API; the app always sends it. */
  version?: number;
  amount: string;
  /** YYYY-MM-DD; defaults to today in the organisation's timezone. */
  date?: string;
  reference: string;
}

/**
 * Records a payment on an Approved or Partly paid claim. The claim row is locked for the whole
 * check-and-insert, so payments made at the same moment (from any API container) are checked one
 * after another and can never add up to more than the amount payable.
 */
export async function recordPayment(ctx: Ctx, claimId: number, input: PaymentInput) {
  assertCanPay(ctx);
  return mutateClaim(ctx, claimId, input.version, async (trx, claim, events) => {
    if (claim.state !== 'approved' && claim.state !== 'partly_paid') throw invalidState('record a payment on', claim.state);
    const amount = toMinor(input.amount);
    if (amount <= 0) throw unprocessable('invalid_amount', 'The payment amount must be more than zero.');
    const payable = toMinor(claim.amount_payable ?? '0');
    const paid = toMinor(claim.amount_paid);
    if (paid + amount > payable) {
      throw unprocessable(
        'exceeds_payable',
        `This payment would take the total paid over the amount payable. At most ${fromMinor(Math.max(0, payable - paid))} can still be paid.`,
        { amountPayable: fromMinor(payable), amountPaid: fromMinor(paid), amountOutstanding: fromMinor(Math.max(0, payable - paid)) },
      );
    }
    const reference = input.reference.trim();
    const duplicate = await trx.selectFrom('payments').select('id').where('claim_id', '=', claimId).where('reference', '=', reference).executeTakeFirst();
    if (duplicate) throw conflict('duplicate_payment_reference', `A payment with reference "${reference}" is already recorded on this claim.`);
    let date = input.date;
    if (!date) {
      const org = await trx.selectFrom('organisations').select('timezone').where('id', '=', ctx.orgId).executeTakeFirstOrThrow();
      date = localDate(ctx.now, org.timezone);
    }
    const res = await trx
      .insertInto('payments')
      .values({
        org_id: ctx.orgId,
        claim_id: claimId,
        amount: fromMinor(amount),
        payment_date: date,
        reference,
        created_by_user_id: ctx.actor.kind === 'user' ? ctx.actor.user.id : null,
        created_by_api_key_id: ctx.actor.kind === 'api_key' ? ctx.actor.apiKey.id : null,
        created_at: ctx.now,
      })
      .executeTakeFirstOrThrow();
    const paymentId = Number(res.insertId);
    const newPaid = paid + amount;
    const settled = newPaid >= payable;
    await trx
      .updateTable('claims')
      .set({ amount_paid: fromMinor(newPaid), state: settled ? 'settled' : 'partly_paid', ...(settled ? { settled_at: ctx.now } : {}) })
      .where('id', '=', claimId)
      .execute();
    await recordAudit(trx, ctx, {
      entityType: 'payment',
      entityId: paymentId,
      claimId,
      action: 'payment.recorded',
      details: { amount: fromMinor(amount), date, reference, totalPaid: fromMinor(newPaid), amountPayable: fromMinor(payable) },
    });
    if (settled) {
      await recordAudit(trx, ctx, { entityType: 'claim', entityId: claimId, claimId, action: 'claim.settled', details: { amountPaid: fromMinor(newPaid) } });
    }
    events.payment = await trx.selectFrom('payments').selectAll().where('id', '=', paymentId).executeTakeFirstOrThrow();
    return events.payment;
  });
}

/** With nothing payable (excess ≥ settlement), an Admin closes the approved claim directly. */
export async function markSettled(ctx: Ctx, claimId: number, input: { version: number }) {
  if (ctx.actor.kind !== 'user' || ctx.actor.user.role !== 'admin') throw forbidden();
  return mutateClaim(ctx, claimId, input.version, async (trx, claim) => {
    if (claim.state !== 'approved') throw invalidState('mark settled', claim.state);
    if (toMinor(claim.amount_payable ?? '0') !== 0) {
      throw unprocessable('amount_payable_not_zero', 'This claim has an amount payable; it is settled when payments reach that amount.');
    }
    await trx.updateTable('claims').set({ state: 'settled', settled_at: ctx.now }).where('id', '=', claimId).execute();
    await recordAudit(trx, ctx, { entityType: 'claim', entityId: claimId, claimId, action: 'claim.settled', details: { amountPayable: '0.00' } });
  });
}
