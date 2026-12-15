import { getDb, withTransaction } from '../db/db.js';
import type { Webhook, WebhookDelivery, WebhookEventType } from '../db/types.js';
import { getConfig } from '../config.js';
import { conflict, notFound, unprocessable } from '../lib/errors.js';
import { isPublicWebhookUrl, PRIVATE_ADDRESS_MESSAGE } from '../lib/netGuard.js';
import { randomBase62 } from '../lib/crypto.js';
import { diff, recordAudit } from './audit.js';
import type { Ctx } from './context.js';
import { enqueueJob } from './jobs.js';

function serialize(w: Webhook) {
  return {
    id: w.id,
    url: w.url,
    events: w.events,
    enabled: w.enabled === 1,
    // Admins need the secret to verify the `Heron-Signature` header on their side.
    secret: w.secret,
    createdAt: w.created_at.toISOString(),
    updatedAt: w.updated_at.toISOString(),
  };
}

async function getWebhookRow(orgId: number, id: number): Promise<Webhook> {
  const w = await getDb().selectFrom('webhooks').selectAll().where('org_id', '=', orgId).where('id', '=', id).executeTakeFirst();
  if (!w) throw notFound('Webhook');
  return w;
}

export async function listWebhooks(ctx: Ctx) {
  const rows = await getDb().selectFrom('webhooks').selectAll().where('org_id', '=', ctx.orgId).orderBy('id').execute();
  return rows.map(serialize);
}

async function assertPublicUrl(url: string): Promise<void> {
  if (!(await isPublicWebhookUrl(url, getConfig().webhookAllowedHosts))) throw unprocessable('webhook_url_private', PRIVATE_ADDRESS_MESSAGE);
}

export async function createWebhook(ctx: Ctx, input: { url: string; events: WebhookEventType[]; enabled?: boolean }) {
  await assertPublicUrl(input.url);
  const id = await withTransaction(async (trx) => {
    const res = await trx
      .insertInto('webhooks')
      .values({
        org_id: ctx.orgId,
        url: input.url,
        events: JSON.stringify(input.events),
        secret: `whsec_${randomBase62(32)}`,
        enabled: input.enabled === false ? 0 : 1,
      })
      .executeTakeFirstOrThrow();
    const hookId = Number(res.insertId);
    await recordAudit(trx, ctx, { entityType: 'webhook', entityId: hookId, action: 'webhook.created', details: { url: input.url, events: input.events } });
    return hookId;
  });
  return serialize(await getWebhookRow(ctx.orgId, id));
}

export async function updateWebhook(ctx: Ctx, id: number, input: { url?: string; events?: WebhookEventType[]; enabled?: boolean }) {
  const before = await getWebhookRow(ctx.orgId, id);
  if (input.url !== undefined) await assertPublicUrl(input.url);
  await withTransaction(async (trx) => {
    const set: Record<string, unknown> = {};
    if (input.url !== undefined) set.url = input.url;
    if (input.events !== undefined) set.events = JSON.stringify(input.events);
    if (input.enabled !== undefined) set.enabled = input.enabled ? 1 : 0;
    if (!Object.keys(set).length) return;
    await trx.updateTable('webhooks').set(set).where('id', '=', id).execute();
    const changes = diff(
      { url: before.url, events: before.events, enabled: before.enabled === 1 },
      { url: input.url ?? before.url, events: input.events ?? before.events, enabled: input.enabled ?? before.enabled === 1 },
    );
    if (Object.keys(changes).length) await recordAudit(trx, ctx, { entityType: 'webhook', entityId: id, action: 'webhook.updated', details: { changes } });
  });
  return serialize(await getWebhookRow(ctx.orgId, id));
}

export async function deleteWebhook(ctx: Ctx, id: number): Promise<void> {
  const before = await getWebhookRow(ctx.orgId, id);
  await withTransaction(async (trx) => {
    await trx.deleteFrom('webhooks').where('id', '=', id).execute();
    await recordAudit(trx, ctx, { entityType: 'webhook', entityId: id, action: 'webhook.deleted', details: { url: before.url } });
  });
}

function serializeDelivery(d: WebhookDelivery) {
  const payload = d.payload as { data?: { claim?: { id?: number; reference?: string } } };
  return {
    id: d.id,
    eventId: d.event_id,
    eventType: d.event_type,
    claimId: payload.data?.claim?.id ?? null,
    claimReference: payload.data?.claim?.reference ?? null,
    status: d.status,
    attempts: d.attempts,
    lastStatusCode: d.last_status_code,
    lastError: d.last_error,
    lastAttemptAt: d.last_attempt_at?.toISOString() ?? null,
    deliveredAt: d.delivered_at?.toISOString() ?? null,
    createdAt: d.created_at.toISOString(),
  };
}

/** The delivery log of one webhook, newest first. */
export async function listDeliveries(ctx: Ctx, webhookId: number, page: { page: number; pageSize: number }) {
  await getWebhookRow(ctx.orgId, webhookId);
  const q = getDb().selectFrom('webhook_deliveries').where('webhook_id', '=', webhookId);
  const [rows, count] = await Promise.all([
    q
      .selectAll()
      .orderBy('created_at', 'desc')
      .orderBy('id', 'desc')
      .limit(page.pageSize)
      .offset((page.page - 1) * page.pageSize)
      .execute(),
    q.select((eb) => eb.fn.countAll<number>().as('n')).executeTakeFirstOrThrow(),
  ]);
  return { items: rows.map(serializeDelivery), total: Number(count.n), page: page.page, pageSize: page.pageSize };
}

/** "Send again": queues one more delivery attempt of the same event (same body and event id). */
export async function resendDelivery(ctx: Ctx, webhookId: number, deliveryId: number) {
  await getWebhookRow(ctx.orgId, webhookId);
  await withTransaction(async (trx) => {
    const d = await trx
      .selectFrom('webhook_deliveries')
      .selectAll()
      .where('id', '=', deliveryId)
      .where('webhook_id', '=', webhookId)
      .forUpdate()
      .executeTakeFirst();
    if (!d) throw notFound('Delivery');
    if (d.status === 'pending') throw conflict('delivery_in_progress', 'This delivery is still being attempted.');
    await trx.updateTable('webhook_deliveries').set({ status: 'pending' }).where('id', '=', deliveryId).execute();
    await enqueueJob(trx, 'deliver_webhook', { deliveryId });
    await recordAudit(trx, ctx, { entityType: 'webhook', entityId: webhookId, action: 'webhook.delivery_resent', details: { deliveryId, eventType: d.event_type } });
  });
  const row = await getDb().selectFrom('webhook_deliveries').selectAll().where('id', '=', deliveryId).executeTakeFirstOrThrow();
  return serializeDelivery(row);
}
