import { sql, type ExpressionBuilder, type RawBuilder, type SqlBool } from 'kysely';
import type { Combinator, RuleCondition } from './types.js';

/**
 * The claim's value for a field, in a query over `claims as c` left-joined to `policies as p`.
 * Missing values are NULL, and every comparison with NULL is not true — the same as the JS
 * evaluator, where a claim without the value never matches.
 */
function column(field: RuleCondition['field']): RawBuilder<unknown> {
  switch (field) {
    case 'amount_claimed':
      return sql`c.amount_claimed`;
    case 'loss_type':
      return sql`c.loss_type`;
    case 'cover_type':
      return sql`p.cover_type`;
    case 'days_from_incident':
      return sql`DATEDIFF(c.received_date, c.incident_date)`;
  }
}

function literal(field: RuleCondition['field'], value: string | number): RawBuilder<unknown> {
  if (field === 'amount_claimed') return sql`CAST(${String(value)} AS DECIMAL(14, 2))`;
  if (field === 'days_from_incident') return sql`${Number(value)}`;
  return sql`${String(value)}`;
}

function conditionSql(c: RuleCondition): RawBuilder<SqlBool> {
  const col = column(c.field);
  if (c.operator === 'in') {
    const values = (Array.isArray(c.value) ? c.value : [c.value]).map((v) => literal(c.field, v));
    return sql<SqlBool>`${col} IN (${sql.join(values)})`;
  }
  const v = literal(c.field, c.value as string | number);
  switch (c.operator) {
    case 'equals':
      return sql<SqlBool>`${col} = ${v}`;
    case 'not_equals':
      return sql<SqlBool>`${col} <> ${v}`;
    case 'greater_than':
      return sql<SqlBool>`${col} > ${v}`;
    case 'less_than':
      return sql<SqlBool>`${col} < ${v}`;
  }
}

/** A rule's conditions as a WHERE expression with the same meaning as `ruleMatches`. */
export function conditionsToSql(conditions: RuleCondition[], combinator: Combinator) {
  return (eb: ExpressionBuilder<any, any>) => {
    const parts = conditions.map(conditionSql);
    return combinator === 'AND' ? eb.and(parts) : eb.or(parts);
  };
}
