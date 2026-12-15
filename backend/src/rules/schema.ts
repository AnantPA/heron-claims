import { z } from 'zod';
import { COVER_TYPES, LOSS_TYPES, PRIORITIES } from '../db/types.js';
import { fromMinor, toMinor } from '../lib/money.js';
import { NUMERIC_FIELDS, RULE_FIELDS, RULE_OPERATORS, type RuleCondition } from './types.js';

const AMOUNT_RE = /^\d{1,12}(\.\d{1,2})?$/;

/** Checks one condition value for its field and returns it in stored form (amounts as "5000.00"). */
function normaliseValue(field: RuleCondition['field'], raw: unknown): { ok: true; value: string | number } | { ok: false; message: string } {
  switch (field) {
    case 'amount_claimed': {
      const s = typeof raw === 'number' || typeof raw === 'string' ? String(raw).trim() : '';
      if (!AMOUNT_RE.test(s)) return { ok: false, message: 'Amount must be a number with at most 2 decimal places.' };
      return { ok: true, value: fromMinor(toMinor(s)) };
    }
    case 'days_from_incident': {
      const n = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
      if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > 36500) {
        return { ok: false, message: 'Days must be a whole number of 0 or more.' };
      }
      return { ok: true, value: n };
    }
    case 'loss_type':
      return typeof raw === 'string' && (LOSS_TYPES as string[]).includes(raw)
        ? { ok: true, value: raw }
        : { ok: false, message: `Type of loss must be one of: ${LOSS_TYPES.join(', ')}.` };
    case 'cover_type':
      return typeof raw === 'string' && (COVER_TYPES as string[]).includes(raw)
        ? { ok: true, value: raw }
        : { ok: false, message: `Cover type must be one of: ${COVER_TYPES.join(', ')}.` };
  }
}

export const conditionSchema = z
  .object({
    field: z.enum(RULE_FIELDS as [string, ...string[]]),
    operator: z.enum(RULE_OPERATORS as [string, ...string[]]),
    value: z.unknown(),
  })
  .transform((c, ctx): RuleCondition => {
    const field = c.field as RuleCondition['field'];
    const operator = c.operator as RuleCondition['operator'];
    if ((operator === 'greater_than' || operator === 'less_than') && !NUMERIC_FIELDS.includes(field)) {
      ctx.addIssue({ code: 'custom', path: ['operator'], message: '"greater than" and "less than" only apply to amount claimed and days from incident.' });
      return z.NEVER;
    }
    if (operator === 'in') {
      if (!Array.isArray(c.value) || c.value.length === 0) {
        ctx.addIssue({ code: 'custom', path: ['value'], message: '"is one of" needs a list with at least one value.' });
        return z.NEVER;
      }
      const values: Array<string | number> = [];
      for (const raw of c.value) {
        const r = normaliseValue(field, raw);
        if (!r.ok) {
          ctx.addIssue({ code: 'custom', path: ['value'], message: r.message });
          return z.NEVER;
        }
        if (!values.includes(r.value)) values.push(r.value);
      }
      return { field, operator, value: values };
    }
    if (Array.isArray(c.value)) {
      ctx.addIssue({ code: 'custom', path: ['value'], message: 'Only "is one of" takes a list of values.' });
      return z.NEVER;
    }
    const r = normaliseValue(field, c.value);
    if (!r.ok) {
      ctx.addIssue({ code: 'custom', path: ['value'], message: r.message });
      return z.NEVER;
    }
    return { field, operator, value: r.value };
  });

export const conditionsSchema = z.array(conditionSchema).min(1, 'Add at least one condition.').max(20);

/** Conditions only, for previewing a draft rule. */
export const ruleDraftSchema = z.object({
  combinator: z.enum(['AND', 'OR']),
  conditions: conditionsSchema,
});

export const ruleInputSchema = z
  .object({
    name: z.string().trim().min(1, 'Name is required.').max(120),
    enabled: z.boolean().optional(),
    combinator: z.enum(['AND', 'OR']),
    conditions: conditionsSchema,
    outcome: z.enum(['require_approval', 'auto_deny']),
    approvalsRequired: z.number().int().min(1).max(3).nullish(),
    approverGroup: z.enum(['adjusters', 'admins', 'users']).nullish(),
    approverUserIds: z.array(z.number().int().positive()).max(50).nullish(),
    priority: z.enum(PRIORITIES as [string, ...string[]]).nullish(),
    denyReason: z.string().trim().max(500).nullish(),
  })
  .transform((r, ctx) => {
    if (r.outcome === 'auto_deny') {
      if (!r.denyReason) {
        ctx.addIssue({ code: 'custom', path: ['denyReason'], message: 'Give the reason shown when a claim is denied by this rule.' });
        return z.NEVER;
      }
      return {
        name: r.name,
        enabled: r.enabled,
        combinator: r.combinator,
        conditions: r.conditions,
        outcome: r.outcome,
        approvalsRequired: null,
        approverGroup: null,
        approverUserIds: [] as number[],
        priority: null,
        denyReason: r.denyReason,
      };
    }
    if (!r.approvalsRequired) {
      ctx.addIssue({ code: 'custom', path: ['approvalsRequired'], message: 'Choose how many approvals are needed (1 to 3).' });
      return z.NEVER;
    }
    if (!r.approverGroup) {
      ctx.addIssue({ code: 'custom', path: ['approverGroup'], message: 'Choose who approves.' });
      return z.NEVER;
    }
    if (!r.priority) {
      ctx.addIssue({ code: 'custom', path: ['priority'], message: 'Choose a priority.' });
      return z.NEVER;
    }
    const userIds = r.approverGroup === 'users' ? [...new Set(r.approverUserIds ?? [])] : [];
    if (r.approverGroup === 'users' && userIds.length < r.approvalsRequired) {
      ctx.addIssue({
        code: 'custom',
        path: ['approverUserIds'],
        message: `Name at least ${r.approvalsRequired} ${r.approvalsRequired === 1 ? 'person' : 'people'} to give ${r.approvalsRequired} approvals.`,
      });
      return z.NEVER;
    }
    return {
      name: r.name,
      enabled: r.enabled,
      combinator: r.combinator,
      conditions: r.conditions,
      outcome: r.outcome,
      approvalsRequired: r.approvalsRequired,
      approverGroup: r.approverGroup,
      approverUserIds: userIds,
      priority: r.priority as (typeof PRIORITIES)[number],
      denyReason: null,
    };
  });

export type RuleInput = z.output<typeof ruleInputSchema>;
export type RuleDraft = z.output<typeof ruleDraftSchema>;
