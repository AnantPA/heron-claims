import type { ApproverGroup, CoverType, LossType, Priority, RuleCondition } from '../db/types.js';

export type { RuleCondition };
export type RuleField = RuleCondition['field'];
export type RuleOperator = RuleCondition['operator'];
export type Combinator = 'AND' | 'OR';

export const RULE_FIELDS: RuleField[] = ['amount_claimed', 'loss_type', 'cover_type', 'days_from_incident'];
export const RULE_OPERATORS: RuleOperator[] = ['equals', 'not_equals', 'greater_than', 'less_than', 'in'];
export const NUMERIC_FIELDS: RuleField[] = ['amount_claimed', 'days_from_incident'];

/** A rule as the evaluator needs it (stored rules and drafts both map to this). */
export interface EngineRule {
  id: number;
  name: string;
  enabled: boolean;
  combinator: Combinator;
  conditions: RuleCondition[];
  outcome: 'require_approval' | 'auto_deny';
  approvalsRequired: number | null;
  approverGroup: ApproverGroup | null;
  priority: Priority | null;
  denyReason: string | null;
  userIds: number[];
}

/** What the rules look at. Amount in minor units; null when the claim doesn't have the value. */
export interface RuleFacts {
  amountClaimed: number | null;
  lossType: LossType | null;
  coverType: CoverType | null;
  daysFromIncident: number | null;
}

export type Decision =
  | {
      kind: 'approval';
      ruleId: number | null;
      ruleName: string;
      approvalsRequired: number;
      group: ApproverGroup;
      userIds: number[];
      priority: Priority;
    }
  | { kind: 'deny'; ruleId: number; ruleName: string; reason: string };
