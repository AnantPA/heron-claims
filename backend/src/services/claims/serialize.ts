import type { Claim, ExtractionJson } from '../../db/types.js';
import { fromMinor, toMinor } from '../../lib/money.js';

export const money = (v: string | null | undefined): string | null => (v === null || v === undefined ? null : fromMinor(toMinor(v)));
export const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);

export function isOverdue(c: Pick<Claim, 'state' | 'ack_deadline_at'>, now: Date): boolean {
  return c.state === 'reported' && now.getTime() > c.ack_deadline_at.getTime();
}

export type ValueField = 'policyNumber' | 'policyholderName' | 'incidentDate' | 'amountClaimed' | 'lossType' | 'description';
export const VALUE_FIELDS: ValueField[] = ['policyNumber', 'policyholderName', 'incidentDate', 'amountClaimed', 'lossType', 'description'];

export function claimValues(c: Claim): Record<ValueField, string | null> {
  return {
    policyNumber: c.policy_number_text,
    policyholderName: c.policyholder_name,
    incidentDate: c.incident_date,
    amountClaimed: money(c.amount_claimed),
    lossType: c.loss_type,
    description: c.description,
  };
}

/** Fields whose current value differs from what was read from the form (or was typed in by hand). */
export function editedFields(c: Claim): ValueField[] {
  const values = claimValues(c);
  const extraction = c.extraction as ExtractionJson | null;
  return VALUE_FIELDS.filter((f) => {
    const current = values[f];
    if (!extraction) return current !== null;
    const read = extraction[f]?.value ?? null;
    const readNorm = f === 'amountClaimed' && read !== null ? money(String(read)) : read;
    return (current ?? null) !== (readNorm ?? null);
  });
}

export function claimSummary(c: Claim & { linked_policy_number?: string | null }, now: Date) {
  return {
    id: c.id,
    reference: c.reference,
    state: c.state,
    version: c.version,
    receivedAt: iso(c.received_at)!,
    receivedDate: c.received_date,
    ackDeadlineAt: iso(c.ack_deadline_at)!,
    overdue: isOverdue(c, now),
    acknowledgedAt: iso(c.acknowledged_at),
    processingStatus: c.processing_status,
    policyId: c.policy_id,
    policyNumber: c.linked_policy_number ?? c.policy_number_text,
    policyholderName: c.policyholder_name,
    incidentDate: c.incident_date,
    lossType: c.loss_type,
    amountClaimed: money(c.amount_claimed),
    settlementAmount: money(c.settlement_amount),
    amountPayable: money(c.amount_payable),
    amountPaid: money(c.amount_paid),
    priority: c.priority,
    approvalRuleName: c.approval_rule_name,
    approverGroup: c.approver_group,
    approvalsRequired: c.approvals_required,
    externalReference: c.external_reference,
    updatedAt: iso(c.updated_at)!,
  };
}
