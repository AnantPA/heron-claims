import { toMinor } from '../lib/money.js';
import type { Decision, EngineRule, RuleCondition, RuleFacts } from './types.js';

export type { Decision, EngineRule, RuleFacts } from './types.js';

/** When no enabled rule matches: one approval from any Adjuster, Normal priority. */
export const DEFAULT_DECISION: Readonly<Extract<Decision, { kind: 'approval' }>> = Object.freeze({
  kind: 'approval',
  ruleId: null,
  ruleName: 'Default rule',
  approvalsRequired: 1,
  group: 'adjusters',
  userIds: [],
  priority: 'Normal',
});

/** The claim's value for a condition's field, in comparable form (amounts in minor units). */
function factFor(field: RuleCondition['field'], facts: RuleFacts): string | number | null {
  switch (field) {
    case 'amount_claimed':
      return facts.amountClaimed;
    case 'loss_type':
      return facts.lossType;
    case 'cover_type':
      return facts.coverType;
    case 'days_from_incident':
      return facts.daysFromIncident;
  }
}

/** A condition value in the same form as the fact it is compared with. */
function operand(field: RuleCondition['field'], value: string | number): string | number {
  if (field === 'amount_claimed') return toMinor(typeof value === 'number' ? value : String(value));
  if (field === 'days_from_incident') return Number(value);
  return String(value);
}

/** One condition against the claim. A claim without the value never matches (same as SQL NULL). */
export function conditionMatches(condition: RuleCondition, facts: RuleFacts): boolean {
  const fact = factFor(condition.field, facts);
  if (fact === null || fact === undefined) return false;
  const { field, operator, value } = condition;
  if (operator === 'in') {
    const list = Array.isArray(value) ? value : [value];
    return list.some((v) => operand(field, v) === fact);
  }
  if (Array.isArray(value)) return false;
  const v = operand(field, value);
  switch (operator) {
    case 'equals':
      return fact === v;
    case 'not_equals':
      return fact !== v;
    case 'greater_than':
      return typeof fact === 'number' && typeof v === 'number' && fact > v;
    case 'less_than':
      return typeof fact === 'number' && typeof v === 'number' && fact < v;
  }
}

export function ruleMatches(rule: Pick<EngineRule, 'combinator' | 'conditions'>, facts: RuleFacts): boolean {
  if (rule.conditions.length === 0) return false;
  return rule.combinator === 'AND'
    ? rule.conditions.every((c) => conditionMatches(c, facts))
    : rule.conditions.some((c) => conditionMatches(c, facts));
}

/** Enabled rules in the Admin's order; the first one that matches decides. */
export function evaluateRules(rules: EngineRule[], facts: RuleFacts): Decision {
  for (const rule of rules) {
    if (!rule.enabled || !ruleMatches(rule, facts)) continue;
    if (rule.outcome === 'auto_deny') {
      return { kind: 'deny', ruleId: rule.id, ruleName: rule.name, reason: rule.denyReason ?? 'Denied by approval rule.' };
    }
    return {
      kind: 'approval',
      ruleId: rule.id,
      ruleName: rule.name,
      approvalsRequired: rule.approvalsRequired ?? 1,
      group: rule.approverGroup ?? 'adjusters',
      userIds: rule.approverGroup === 'users' ? [...rule.userIds] : [],
      priority: rule.priority ?? 'Normal',
    };
  }
  return { ...DEFAULT_DECISION, userIds: [] };
}
