import type { RuleCondition, RuleField, RuleOperator } from '../../api/types';
import { formatMoney } from '../../lib/format';

export const FIELD_LABEL: Record<RuleField, string> = {
  amount_claimed: 'Amount claimed',
  loss_type: 'Type of loss',
  cover_type: 'Cover type',
  days_from_incident: 'Days from incident to receipt',
};
export const OPERATOR_LABEL: Record<RuleOperator, string> = {
  equals: 'equals',
  not_equals: 'does not equal',
  greater_than: 'is greater than',
  less_than: 'is less than',
  in: 'is one of',
};

export function conditionText(c: RuleCondition, currency: string): string {
  const one = (v: string | number) => (c.field === 'amount_claimed' ? formatMoney(String(v), currency) : c.field === 'days_from_incident' ? `${v} days` : String(v));
  const value = Array.isArray(c.value) ? c.value.map(one).join(', ') : one(c.value);
  return `${FIELD_LABEL[c.field]} ${OPERATOR_LABEL[c.operator]} ${value}`;
}
