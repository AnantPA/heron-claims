import { describe, expect, test } from 'vitest';
import { conditionMatches, DEFAULT_DECISION, evaluateRules, type EngineRule, type RuleFacts } from '../../src/rules/engine.js';
import { ruleInputSchema } from '../../src/rules/schema.js';

const facts: RuleFacts = { amountClaimed: 1845000, lossType: 'Water damage', coverType: 'Home', daysFromIncident: 12 };

function rule(partial: Partial<EngineRule>): EngineRule {
  return {
    id: 1,
    name: 'Rule',
    enabled: true,
    combinator: 'AND',
    conditions: [],
    outcome: 'require_approval',
    approvalsRequired: 2,
    approverGroup: 'adjusters',
    priority: 'High',
    denyReason: null,
    userIds: [],
    ...partial,
  };
}

describe('conditions', () => {
  test('greater than / less than compare amounts in currency units, boundary excluded', () => {
    expect(conditionMatches({ field: 'amount_claimed', operator: 'greater_than', value: 18449.99 }, facts)).toBe(true);
    expect(conditionMatches({ field: 'amount_claimed', operator: 'greater_than', value: 18450 }, facts)).toBe(false);
    expect(conditionMatches({ field: 'amount_claimed', operator: 'less_than', value: '18450.01' }, facts)).toBe(true);
    expect(conditionMatches({ field: 'amount_claimed', operator: 'equals', value: 18450 }, facts)).toBe(true);
  });

  test('is one of / equals / does not equal on categories', () => {
    expect(conditionMatches({ field: 'loss_type', operator: 'in', value: ['Fire', 'Water damage'] }, facts)).toBe(true);
    expect(conditionMatches({ field: 'loss_type', operator: 'in', value: ['Fire', 'Theft'] }, facts)).toBe(false);
    expect(conditionMatches({ field: 'cover_type', operator: 'equals', value: 'Home' }, facts)).toBe(true);
    expect(conditionMatches({ field: 'cover_type', operator: 'not_equals', value: 'Home' }, facts)).toBe(false);
  });

  test('days from incident to receipt', () => {
    expect(conditionMatches({ field: 'days_from_incident', operator: 'greater_than', value: 10 }, facts)).toBe(true);
    expect(conditionMatches({ field: 'days_from_incident', operator: 'in', value: [12, 13] }, facts)).toBe(true);
  });

  test('a missing fact never matches', () => {
    const missing = { ...facts, lossType: null };
    expect(conditionMatches({ field: 'loss_type', operator: 'not_equals', value: 'Fire' }, missing)).toBe(false);
  });
});

describe('evaluateRules', () => {
  test('AND needs every condition, OR needs any', () => {
    const conditions = [
      { field: 'amount_claimed' as const, operator: 'greater_than' as const, value: 10000 },
      { field: 'loss_type' as const, operator: 'equals' as const, value: 'Fire' },
    ];
    expect(evaluateRules([rule({ combinator: 'AND', conditions })], facts)).toEqual(DEFAULT_DECISION);
    expect(evaluateRules([rule({ combinator: 'OR', conditions })], facts)).toMatchObject({ kind: 'approval', ruleId: 1, approvalsRequired: 2 });
  });

  test('the first matching enabled rule in order decides; disabled rules are skipped', () => {
    const always = [{ field: 'amount_claimed' as const, operator: 'greater_than' as const, value: 0 }];
    const decision = evaluateRules(
      [
        rule({ id: 1, name: 'Off', enabled: false, conditions: always }),
        rule({ id: 2, name: 'Deny', outcome: 'auto_deny', denyReason: 'Late notification', conditions: always }),
        rule({ id: 3, name: 'Later', conditions: always }),
      ],
      facts,
    );
    expect(decision).toEqual({ kind: 'deny', ruleId: 2, ruleName: 'Deny', reason: 'Late notification' });
  });

  test('no match falls back to one approval from any adjuster at Normal priority', () => {
    expect(DEFAULT_DECISION).toEqual({
      kind: 'approval',
      ruleId: null,
      ruleName: 'Default rule',
      approvalsRequired: 1,
      group: 'adjusters',
      userIds: [],
      priority: 'Normal',
    });
    expect(evaluateRules([], facts)).toEqual(DEFAULT_DECISION);
  });

  test('named-user outcome carries the users', () => {
    const d = evaluateRules(
      [rule({ approverGroup: 'users', userIds: [7, 9], approvalsRequired: 2, conditions: [{ field: 'cover_type', operator: 'equals', value: 'Home' }] })],
      facts,
    );
    expect(d).toMatchObject({ kind: 'approval', group: 'users', userIds: [7, 9] });
  });
});

describe('rule validation', () => {
  const base = {
    name: 'Big claims',
    combinator: 'AND',
    conditions: [{ field: 'amount_claimed', operator: 'greater_than', value: 5000 }],
    outcome: 'require_approval',
    approvalsRequired: 2,
    approverGroup: 'adjusters',
    priority: 'High',
  };

  test('a valid rule passes', () => {
    expect(ruleInputSchema.safeParse(base).success).toBe(true);
  });

  test('greater than is only for numeric fields', () => {
    const bad = { ...base, conditions: [{ field: 'loss_type', operator: 'greater_than', value: 'Fire' }] };
    expect(ruleInputSchema.safeParse(bad).success).toBe(false);
  });

  test('categories must be known values and "is one of" needs a list', () => {
    expect(ruleInputSchema.safeParse({ ...base, conditions: [{ field: 'loss_type', operator: 'equals', value: 'Meteor' }] }).success).toBe(false);
    expect(ruleInputSchema.safeParse({ ...base, conditions: [{ field: 'loss_type', operator: 'in', value: 'Fire' }] }).success).toBe(false);
  });

  test('at least one condition, 1 to 3 approvals, a reason for automatic denial', () => {
    expect(ruleInputSchema.safeParse({ ...base, conditions: [] }).success).toBe(false);
    expect(ruleInputSchema.safeParse({ ...base, approvalsRequired: 4 }).success).toBe(false);
    expect(ruleInputSchema.safeParse({ ...base, outcome: 'auto_deny' }).success).toBe(false);
    expect(ruleInputSchema.safeParse({ ...base, outcome: 'auto_deny', denyReason: 'Excluded peril' }).success).toBe(true);
  });

  test('named users group needs at least N users', () => {
    expect(ruleInputSchema.safeParse({ ...base, approverGroup: 'users', approverUserIds: [1] }).success).toBe(false);
    expect(ruleInputSchema.safeParse({ ...base, approverGroup: 'users', approverUserIds: [1, 2] }).success).toBe(true);
  });
});
