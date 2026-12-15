import type { Claim, Payment } from '../../db/types.js';
import { iso, isOverdue, money } from './serialize.js';

export type ClaimWithPolicyNumber = Claim & { linked_policy_number?: string | null };

/**
 * The claim as partners see it (public API responses and webhook bodies). Never includes the
 * policyholder's date of birth, internal user ids or the extracted text.
 */
export function toPublicClaim(c: ClaimWithPolicyNumber, now: Date) {
  return {
    id: c.id,
    reference: c.reference,
    state: c.state,
    external_reference: c.external_reference,
    received_at: iso(c.received_at),
    acknowledgement_deadline: iso(c.ack_deadline_at),
    overdue: isOverdue(c, now),
    acknowledged_at: iso(c.acknowledged_at),
    processing_status: c.processing_status,
    policy_number: c.linked_policy_number ?? c.policy_number_text,
    policy_linked: c.policy_id !== null,
    policyholder_name: c.policyholder_name,
    incident_date: c.incident_date,
    loss_type: c.loss_type,
    amount_claimed: money(c.amount_claimed),
    description: c.description,
    approval_rule: c.approval_rule_name,
    approvals_required: c.approvals_required,
    priority: c.priority,
    settlement_amount: money(c.settlement_amount),
    amount_payable: money(c.amount_payable),
    amount_paid: money(c.amount_paid),
    denial_reason: c.denial_reason,
    approved_at: iso(c.approved_at),
    settled_at: iso(c.settled_at),
    created_at: iso(c.created_at),
    updated_at: iso(c.updated_at),
  };
}

export type PublicClaim = ReturnType<typeof toPublicClaim>;

export function toPublicPayment(p: Payment) {
  return {
    id: p.id,
    claim_id: p.claim_id,
    amount: money(p.amount),
    date: p.payment_date,
    reference: p.reference,
    created_at: iso(p.created_at),
  };
}
