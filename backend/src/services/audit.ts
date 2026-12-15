import { getDb, type DbOrTrx } from '../db/db.js';
import type { AuditEvent } from '../db/types.js';
import { actorApiKeyId, actorLabel, actorUserId, type Ctx } from './context.js';

export type AuditEntity = 'claim' | 'rule' | 'api_key' | 'payment' | 'policy_dob' | 'webhook' | 'comment';

export interface AuditInput {
  entityType: AuditEntity;
  entityId?: number | null;
  claimId?: number | null;
  action: string;
  details?: Record<string, unknown>;
}

/** Records who did what. Call inside the same transaction as the change it describes. */
export async function recordAudit(db: DbOrTrx, ctx: Ctx, input: AuditInput): Promise<void> {
  await db
    .insertInto('audit_events')
    .values({
      org_id: ctx.orgId,
      entity_type: input.entityType,
      entity_id: input.entityId ?? null,
      claim_id: input.claimId ?? null,
      action: input.action,
      actor_type: ctx.actor.kind,
      actor_user_id: actorUserId(ctx.actor),
      actor_api_key_id: actorApiKeyId(ctx.actor),
      actor_label: actorLabel(ctx.actor),
      details: input.details ? JSON.stringify(input.details) : null,
      created_at: ctx.now,
    })
    .execute();
}

/** Field-level diff for audit details: { field: { from, to } } for changed fields only. */
export function diff(before: Record<string, unknown>, after: Record<string, unknown>): Record<string, { from: unknown; to: unknown }> {
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  for (const key of Object.keys(after)) {
    const a = before[key] ?? null;
    const b = after[key] ?? null;
    if (JSON.stringify(a) !== JSON.stringify(b)) changes[key] = { from: a, to: b };
  }
  return changes;
}

export function serializeAudit(e: AuditEvent) {
  return {
    id: e.id,
    entityType: e.entity_type,
    entityId: e.entity_id,
    claimId: e.claim_id,
    action: e.action,
    actor: {
      type: e.actor_type,
      userId: e.actor_user_id,
      apiKeyId: e.actor_api_key_id,
      label: e.actor_label,
    },
    details: e.details,
    createdAt: e.created_at.toISOString(),
  };
}

export async function listAudit(
  ctx: Ctx,
  filters: { entityType?: string; claimId?: number; actorUserId?: number; page: number; pageSize: number },
) {
  let q = getDb().selectFrom('audit_events').where('org_id', '=', ctx.orgId);
  if (filters.entityType) q = q.where('entity_type', '=', filters.entityType);
  if (filters.claimId) q = q.where('claim_id', '=', filters.claimId);
  if (filters.actorUserId) q = q.where('actor_user_id', '=', filters.actorUserId);
  const [rows, count] = await Promise.all([
    q
      .selectAll()
      .orderBy('created_at', 'desc')
      .orderBy('id', 'desc')
      .limit(filters.pageSize)
      .offset((filters.page - 1) * filters.pageSize)
      .execute(),
    q.select((eb) => eb.fn.countAll<number>().as('n')).executeTakeFirstOrThrow(),
  ]);
  return { items: rows.map(serializeAudit), total: Number(count.n) };
}

export async function claimHistory(orgId: number, claimId: number) {
  const rows = await getDb()
    .selectFrom('audit_events')
    .selectAll()
    .where('org_id', '=', orgId)
    .where('claim_id', '=', claimId)
    .orderBy('created_at', 'asc')
    .orderBy('id', 'asc')
    .execute();
  return rows.map(serializeAudit);
}
