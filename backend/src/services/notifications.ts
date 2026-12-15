import type { DbOrTrx } from '../db/db.js';
import type { Claim } from '../db/types.js';
import { getConfig } from '../config.js';
import { toMinor } from '../lib/money.js';
import { enqueueJob } from './jobs.js';

export interface Recipient {
  id: number;
  email: string;
  name: string;
}

export interface Email {
  subject: string;
  text: string;
}

/** The payload of a `send_email` job. */
export interface EmailJobPayload extends Email {
  to: Array<{ email: string; name: string }>;
}

export function formatMoney(amount: string | null, currency: string): string {
  if (amount === null) return 'not set';
  return new Intl.NumberFormat('en-GB', { style: 'currency', currency }).format(toMinor(amount) / 100);
}

const claimUrl = (claimId: number) => `${getConfig().appBaseUrl}/claims/${claimId}`;

function claimLine(claim: Claim, currency: string): string {
  const parts = [claim.policyholder_name ?? 'Unknown policyholder', claim.loss_type ?? 'type of loss not set'];
  parts.push(`amount claimed ${formatMoney(claim.amount_claimed, currency)}`);
  return parts.join(', ');
}

// --- Email builders (plain text; Mailpit shows them as-is) --------------------------------------

export function needsApprovalEmail(to: Recipient, claim: Claim, currency: string, reason: 'assigned' | 'amount_changed'): Email {
  const n = claim.approvals_required ?? 1;
  const lines = [
    `Hi ${to.name},`,
    '',
    reason === 'amount_changed'
      ? `The settlement amount on claim ${claim.reference} was changed to ${formatMoney(claim.settlement_amount, currency)}, so your earlier approval no longer counts. Please review it again.`
      : `Claim ${claim.reference} is waiting for your approval.`,
    '',
    `Claim: ${claimLine(claim, currency)}`,
    `Approval rule: ${claim.approval_rule_name ?? 'Default rule'} — ${n} approval${n === 1 ? '' : 's'} needed, priority ${claim.priority ?? 'Normal'}`,
    '',
    `Open the claim: ${claimUrl(claim.id)}`,
  ];
  return {
    subject:
      reason === 'amount_changed'
        ? `Claim ${claim.reference}: settlement amount changed — approval needed again`
        : `Claim ${claim.reference} needs your approval`,
    text: lines.join('\n'),
  };
}

export function deniedEmail(to: Recipient, claim: Claim, currency: string, reason: string, deniedBy: string): Email {
  return {
    subject: `Claim ${claim.reference} was denied`,
    text: [
      `Hi ${to.name},`,
      '',
      `Claim ${claim.reference}, which you acknowledged, was denied by ${deniedBy}.`,
      '',
      `Reason: ${reason}`,
      `Claim: ${claimLine(claim, currency)}`,
      '',
      `Open the claim: ${claimUrl(claim.id)}`,
    ].join('\n'),
  };
}

export function infoRequestedEmail(to: Recipient, claim: Claim, currency: string, question: string, askedBy: string): Email {
  return {
    subject: `Information requested on claim ${claim.reference}`,
    text: [
      `Hi ${to.name},`,
      '',
      `${askedBy} has a question about claim ${claim.reference}, which you acknowledged:`,
      '',
      question,
      '',
      `Claim: ${claimLine(claim, currency)}`,
      `Answer it and send the claim back: ${claimUrl(claim.id)}`,
    ].join('\n'),
  };
}

export function overdueEmail(to: Recipient, claim: Claim, currency: string, deadlineLocal: string): Email {
  return {
    subject: `Claim ${claim.reference} is overdue for acknowledgement`,
    text: [
      `Hi ${to.name},`,
      '',
      `Claim ${claim.reference} has not been acknowledged and its deadline (${deadlineLocal}) has passed.`,
      '',
      `Claim: ${claimLine(claim, currency)}`,
      '',
      `Open the claim: ${claimUrl(claim.id)}`,
    ].join('\n'),
  };
}

export function mentionEmail(to: Recipient, claim: Pick<Claim, 'id' | 'reference'>, author: string, body: string): Email {
  return {
    subject: `${author} mentioned you on claim ${claim.reference}`,
    text: [`Hi ${to.name},`, '', `${author} mentioned you in a comment on claim ${claim.reference}:`, '', body, '', `Open the claim: ${claimUrl(claim.id)}`].join('\n'),
  };
}

// --- Queueing -------------------------------------------------------------------------------------

/** Queues one email per recipient, in the caller's transaction. */
export async function queueEmails(db: DbOrTrx, recipients: Recipient[], build: (r: Recipient) => Email): Promise<void> {
  for (const r of recipients) {
    const email = build(r);
    const payload: EmailJobPayload = { to: [{ email: r.email, name: r.name }], subject: email.subject, text: email.text };
    await enqueueJob(db, 'send_email', payload as unknown as Record<string, unknown>);
  }
}

async function orgCurrency(db: DbOrTrx, orgId: number): Promise<string> {
  const org = await db.selectFrom('organisations').select('currency').where('id', '=', orgId).executeTakeFirstOrThrow();
  return org.currency;
}

async function activeUsers(db: DbOrTrx, orgId: number, ids: number[]): Promise<Recipient[]> {
  if (!ids.length) return [];
  return db
    .selectFrom('users')
    .select(['id', 'email', 'name'])
    .where('org_id', '=', orgId)
    .where('active', '=', 1)
    .where('id', 'in', ids)
    .orderBy('id')
    .execute();
}

/** Everyone who can approve the claim right now (never the person who acknowledged it). */
export async function approverRecipients(db: DbOrTrx, claim: Claim): Promise<Recipient[]> {
  let rows: Recipient[];
  if (claim.approver_group === 'users') {
    const named = await db.selectFrom('claim_approvers').select('user_id').where('claim_id', '=', claim.id).execute();
    rows = await activeUsers(db, claim.org_id, named.map((n) => n.user_id));
  } else if (claim.approver_group) {
    rows = await db
      .selectFrom('users')
      .select(['id', 'email', 'name'])
      .where('org_id', '=', claim.org_id)
      .where('active', '=', 1)
      .where('role', '=', claim.approver_group === 'admins' ? 'admin' : 'adjuster')
      .orderBy('id')
      .execute();
  } else {
    rows = [];
  }
  return rows.filter((r) => r.id !== claim.acknowledged_by_user_id);
}

/** "Needs approval" to the approver group, or to `onlyUserIds` among them. */
export async function notifyNeedsApproval(db: DbOrTrx, claim: Claim, opts: { onlyUserIds?: number[]; reason?: 'assigned' | 'amount_changed' } = {}) {
  let recipients = await approverRecipients(db, claim);
  if (opts.onlyUserIds) recipients = recipients.filter((r) => opts.onlyUserIds!.includes(r.id));
  if (!recipients.length) return;
  const currency = await orgCurrency(db, claim.org_id);
  await queueEmails(db, recipients, (r) => needsApprovalEmail(r, claim, currency, opts.reason ?? 'assigned'));
}

async function acknowledger(db: DbOrTrx, claim: Claim): Promise<Recipient[]> {
  return claim.acknowledged_by_user_id ? activeUsers(db, claim.org_id, [claim.acknowledged_by_user_id]) : [];
}

export async function notifyDenied(db: DbOrTrx, claim: Claim, reason: string, deniedBy: string) {
  const to = await acknowledger(db, claim);
  if (!to.length) return;
  const currency = await orgCurrency(db, claim.org_id);
  await queueEmails(db, to, (r) => deniedEmail(r, claim, currency, reason, deniedBy));
}

export async function notifyInformationRequested(db: DbOrTrx, claim: Claim, question: string, askedBy: string) {
  const to = await acknowledger(db, claim);
  if (!to.length) return;
  const currency = await orgCurrency(db, claim.org_id);
  await queueEmails(db, to, (r) => infoRequestedEmail(r, claim, currency, question, askedBy));
}
