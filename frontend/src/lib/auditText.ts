import type { AuditEvent } from '../api/types';
import { formatDate, formatMoney } from './format';

const FIELD_LABEL: Record<string, string> = {
  policyNumber: 'policy number',
  policyholderName: 'policyholder',
  incidentDate: 'date of incident',
  amountClaimed: 'amount claimed',
  lossType: 'type of loss',
  description: 'description',
};

const GROUP: Record<string, string> = { adjusters: 'any Adjuster', admins: 'any Admin', users: 'named people' };

function show(v: unknown, currency: string, field?: string): string {
  if (v === null || v === undefined || v === '') return 'empty';
  if (field === 'amountClaimed') return formatMoney(String(v), currency);
  if (field === 'incidentDate') return formatDate(String(v));
  if (Array.isArray(v)) return v.join(', ');
  if (typeof v === 'object') return JSON.stringify(v);
  const s = String(v);
  return s.length > 80 ? `${s.slice(0, 77)}…` : s;
}

/**
 * One plain sentence per audit event ("Set the settlement amount to £1,200.00"), plus optional detail
 * lines. Unknown actions fall back to the action name so nothing is ever hidden.
 */
export function describeAudit(e: AuditEvent, currency: string): { text: string; detail?: string[] } {
  const d = (e.details ?? {}) as Record<string, any>;
  const money = (v: unknown) => formatMoney(v as string, currency);
  switch (e.action) {
    case 'claim.created':
      return { text: d.source === 'public_api' ? 'Created the claim through the public API' : d.source === 'bulk_load' ? 'Loaded the claim (bulk data)' : 'Uploaded the claim form', detail: [d.fileName, d.externalReference ? `External reference ${d.externalReference}` : ''].filter(Boolean) };
    case 'claim.form_read':
      return { text: 'Read the claim form' };
    case 'claim.form_read_failed':
      return { text: 'Couldn’t read the claim form', detail: [d.error] };
    case 'claim.form_read_retried':
      return { text: 'Asked for the form to be read again' };
    case 'claim.values_updated': {
      const changes = Object.entries((d.changes ?? {}) as Record<string, { from: unknown; to: unknown }>);
      return {
        text: `Corrected ${changes.map(([k]) => FIELD_LABEL[k] ?? k).join(', ')}`,
        detail: changes.map(([k, c]) => `${FIELD_LABEL[k] ?? k}: ${show(c.from, currency, k)} → ${show(c.to, currency, k)}`),
      };
    }
    case 'claim.policy_linked':
      return { text: d.to ? `Linked policy ${d.to}` : `Unlinked policy ${d.from ?? ''}`.trim(), detail: d.from && d.to ? [`Previously ${d.from}`] : undefined };
    case 'claim.acknowledged':
      return { text: d.onTime === false ? 'Acknowledged the claim, after the deadline' : 'Acknowledged the claim' };
    case 'claim.assessment_started':
      return {
        text: `Sent for assessment by rule “${d.rule}”`,
        detail: [`Needs ${d.approvalsRequired} approval${d.approvalsRequired === 1 ? '' : 's'} from ${GROUP[d.approverGroup] ?? d.approverGroup}, ${String(d.priority).toLowerCase()} priority`],
      };
    case 'claim.denied':
      return 'automatic' in d && d.automatic
        ? { text: `Denied automatically by rule “${d.rule}”`, detail: [d.reason] }
        : { text: 'Denied the claim', detail: [d.reason] };
    case 'claim.information_requested':
      return { text: 'Asked for more information', detail: [d.question] };
    case 'claim.information_provided':
      return { text: 'Answered and sent the claim back', detail: [d.answer, d.approvalsInvalidated ? `${d.approvalsInvalidated} approval(s) no longer count` : ''].filter(Boolean) };
    case 'claim.settlement_amount_set':
      return {
        text: `Set the settlement amount to ${money(d.to)}`,
        detail: [d.from ? `Was ${money(d.from)}` : '', d.approvalsInvalidated ? `${d.approvalsInvalidated} earlier approval(s) no longer count` : ''].filter(Boolean),
      };
    case 'claim.approval_given':
      return { text: `Approved ${money(d.amount)}`, detail: [`${d.approvalsGiven} of ${d.approvalsRequired} approvals`] };
    case 'claim.approved':
      return { text: 'Claim approved', detail: [`Settlement ${money(d.settlementAmount)} less excess ${money(d.excess)}: ${money(d.amountPayable)} payable`] };
    case 'claim.reassigned':
      return { text: `Reassigned approval to ${(d.to as string[]).join(', ')}`, detail: [`Was ${Array.isArray(d.from) ? d.from.join(', ') : d.from}`] };
    case 'claim.settled':
      return { text: 'amountPaid' in d ? `Settled: ${money(d.amountPaid)} paid in full` : 'Marked settled (nothing payable)' };
    case 'claim.overdue':
      return { text: 'Missed the acknowledgement deadline', detail: [`${d.adminsEmailed} Admin(s) emailed`] };
    case 'payment.recorded':
      return { text: `Recorded a payment of ${money(d.amount)}`, detail: [`Reference ${d.reference}, dated ${formatDate(d.date)}`, `Paid so far ${money(d.totalPaid)} of ${money(d.amountPayable)}`] };
    case 'rule.created':
      return { text: `Created rule “${d.rule?.name}”` };
    case 'rule.updated': {
      const changes = Object.keys(d.changes ?? {});
      return { text: `Changed rule “${d.name}”`, detail: changes.length ? [`Changed: ${changes.join(', ')}`] : undefined };
    }
    case 'rule.enabled':
      return { text: `Turned on rule “${d.name}”` };
    case 'rule.disabled':
      return { text: `Turned off rule “${d.name}”` };
    case 'rule.deleted':
      return { text: `Deleted rule “${d.rule?.name}”` };
    case 'rule.reordered':
      return { text: 'Reordered the approval rules', detail: [`New order: ${(d.to as string[]).join(', ')}`] };
    case 'api_key.created':
      return { text: `Created API key “${d.name}”`, detail: [`${d.access === 'read' ? 'Read-only' : 'Read and write'}, starts ${d.prefix}`] };
    case 'api_key.revoked':
      return { text: `Revoked API key “${d.name}”`, detail: [`Starts ${d.prefix}`] };
    case 'webhook.created':
      return { text: `Added webhook ${d.url}`, detail: [(d.events as string[]).join(', ')] };
    case 'webhook.updated':
      return { text: 'Changed a webhook', detail: Object.entries((d.changes ?? {}) as Record<string, { from: unknown; to: unknown }>).map(([k, c]) => `${k}: ${show(c.from, currency)} → ${show(c.to, currency)}`) };
    case 'webhook.deleted':
      return { text: `Deleted webhook ${d.url}` };
    case 'webhook.delivery_resent':
      return { text: `Resent a ${d.eventType} delivery` };
    case 'dob_set':
      return { text: `Added the date of birth on policy ${d.policyNumber}` };
    case 'dob_changed':
      return { text: `Changed the date of birth on policy ${d.policyNumber}` };
    case 'dob_removed':
      return { text: `Removed the date of birth on policy ${d.policyNumber}` };
    default:
      return { text: String((e as { action: string }).action) };
  }
}
