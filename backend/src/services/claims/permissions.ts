import type { Claim } from '../../db/types.js';
import { toMinor } from '../../lib/money.js';
import type { SessionUser } from '../context.js';
import { inApproverGroup } from './visibility.js';

export type ClaimAction =
  | 'edit'
  | 'acknowledge'
  | 'setAmount'
  | 'approve'
  | 'deny'
  | 'requestInfo'
  | 'respond'
  | 'reassign'
  | 'recordPayment'
  | 'markSettled'
  | 'comment'
  | 'retryProcessing';

export const readingDone = (c: Claim) => c.processing_status === 'completed' || c.processing_status === 'failed';

/** What this user may do to this claim right now (the server enforces the same rules per action). */
export function allowedActions(
  claim: Claim,
  user: SessionUser,
  facts: { namedApproverIds: number[]; approvedCurrentAmount: boolean },
): ClaimAction[] {
  const actions: ClaimAction[] = [];
  const handlerOrAdmin = user.role === 'handler' || user.role === 'admin';
  const s = claim.state;
  if (handlerOrAdmin && (s === 'reported' || s === 'information_requested') && readingDone(claim)) actions.push('edit');
  if (handlerOrAdmin && s === 'reported' && readingDone(claim)) actions.push('acknowledge');
  if (s === 'in_assessment' && inApproverGroup(claim, user, facts.namedApproverIds)) {
    actions.push('setAmount', 'deny', 'requestInfo');
    if (claim.settlement_amount !== null && claim.acknowledged_by_user_id !== user.id && !facts.approvedCurrentAmount) {
      actions.push('approve');
    }
  }
  if (handlerOrAdmin && s === 'information_requested') actions.push('respond');
  if (user.role === 'admin' && s === 'in_assessment') actions.push('reassign');
  if (user.role === 'admin' && (s === 'approved' || s === 'partly_paid')) {
    const payable = toMinor(claim.amount_payable ?? '0');
    if (payable > toMinor(claim.amount_paid)) actions.push('recordPayment');
    if (s === 'approved' && payable === 0) actions.push('markSettled');
  }
  actions.push('comment');
  if (user.role === 'admin' && claim.processing_status === 'failed') actions.push('retryProcessing');
  return actions;
}
