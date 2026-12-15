import type { LossType } from '../../db/types.js';
import { conflict, forbidden, invalidState } from '../../lib/errors.js';
import { recordAudit, diff } from '../audit.js';
import { requireUserActor, type Ctx } from '../context.js';
import { getPolicy } from '../policies.js';
import { mutateClaim } from './mutate.js';
import { claimValues, type ValueField } from './serialize.js';

export interface ValuesInput {
  policyNumber?: string | null;
  policyholderName?: string | null;
  incidentDate?: string | null;
  amountClaimed?: string | null;
  lossType?: LossType | null;
  description?: string | null;
}

const COLUMN: Record<ValueField, string> = {
  policyNumber: 'policy_number_text',
  policyholderName: 'policyholder_name',
  incidentDate: 'incident_date',
  amountClaimed: 'amount_claimed',
  lossType: 'loss_type',
  description: 'description',
};

/** Handler/Admin corrects the values read from the form and/or links the claim to a policy. */
export async function updateClaimValues(ctx: Ctx, claimId: number, input: { version: number; values?: ValuesInput; policyId?: number | null }) {
  const user = requireUserActor(ctx);
  if (user.role !== 'handler' && user.role !== 'admin') throw forbidden();
  return mutateClaim(ctx, claimId, input.version, async (trx, claim) => {
    if (claim.state !== 'reported' && claim.state !== 'information_requested') throw invalidState('edit', claim.state);
    if (claim.processing_status === 'pending' || claim.processing_status === 'processing') {
      throw conflict('processing_in_progress', 'The form is still being read. Try again in a moment.');
    }
    const set: Record<string, unknown> = {};
    const before = claimValues(claim);
    const after: Record<string, unknown> = {};
    for (const [field, value] of Object.entries(input.values ?? {}) as [ValueField, string | null][]) {
      if (value === undefined) continue;
      const v = typeof value === 'string' && value.trim() === '' ? null : value;
      set[COLUMN[field]] = v;
      after[field] = v;
    }
    const changes = diff(before, after);
    if (input.policyId !== undefined && input.policyId !== claim.policy_id) {
      const from = claim.policy_id ? (await getPolicy(ctx.orgId, claim.policy_id, trx)).policy_number : null;
      const to = input.policyId ? (await getPolicy(ctx.orgId, input.policyId, trx)).policy_number : null;
      set.policy_id = input.policyId;
      await recordAudit(trx, ctx, { entityType: 'claim', entityId: claimId, claimId, action: 'claim.policy_linked', details: { from, to } });
    }
    if (Object.keys(set).length) await trx.updateTable('claims').set(set).where('id', '=', claimId).execute();
    if (Object.keys(changes).length) {
      await recordAudit(trx, ctx, { entityType: 'claim', entityId: claimId, claimId, action: 'claim.values_updated', details: { changes } });
    }
  });
}
