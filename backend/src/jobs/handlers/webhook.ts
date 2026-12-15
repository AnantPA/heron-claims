import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { getConfig } from '../../config.js';
import { getDb } from '../../db/db.js';
import { hmacSha256Hex } from '../../lib/crypto.js';
import { assertPublicLiteral, guardedLookup, PrivateAddressError } from '../../lib/netGuard.js';
import { webhookAttempts } from '../../lib/metrics.js';
import type { JobContext } from '../types.js';

const TIMEOUT_MS = 10_000;

/** `Heron-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>" with the webhook's secret>` */
export function signatureHeader(secret: string, body: string, at: Date): string {
  const t = Math.floor(at.getTime() / 1000);
  return `t=${t},v1=${hmacSha256Hex(secret, `${t}.${body}`)}`;
}

/**
 * POSTs the body and resolves with the status code. Redirects are not followed, and private
 * addresses are refused (see lib/netGuard), unless the host is in WEBHOOK_ALLOWED_HOSTS.
 */
function post(rawUrl: string, headers: Record<string, string>, body: string): Promise<number> {
  const url = new URL(rawUrl);
  const allowed = getConfig().webhookAllowedHosts;
  assertPublicLiteral(url, allowed);
  const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const req = send(
      url,
      {
        method: 'POST',
        headers: { ...headers, 'content-length': String(Buffer.byteLength(body)) },
        lookup: guardedLookup(allowed),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      },
      (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}

/** What an Admin sees in the delivery log when a request fails before any answer. */
function describeFailure(err: unknown): string {
  if (err instanceof PrivateAddressError) return err.message;
  if (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError')) return 'No answer within 10 seconds.';
  return `The request failed: ${err instanceof Error ? err.message : String(err)}`;
}

/**
 * Sends one webhook delivery. A 2xx answer marks it delivered; anything else (or no answer within
 * 10 seconds) is recorded on the delivery and thrown so the job runner retries with backoff. The
 * last attempt marks the delivery failed (an Admin can send it again from the delivery log).
 */
export async function handleWebhookDelivery(payload: { deliveryId: number }, ctx: JobContext): Promise<void> {
  const db = getDb();
  const d = await db
    .selectFrom('webhook_deliveries as d')
    .innerJoin('webhooks as w', 'w.id', 'd.webhook_id')
    .select(['d.id', 'd.event_id', 'd.event_type', 'd.payload', 'w.url', 'w.secret', 'w.enabled'])
    .where('d.id', '=', payload.deliveryId)
    .executeTakeFirst();
  if (!d) return; // The webhook was deleted; nothing left to deliver.
  if (!d.enabled) {
    await db
      .updateTable('webhook_deliveries')
      .set({ status: 'failed', last_error: 'The webhook is turned off.', last_attempt_at: ctx.now })
      .where('id', '=', d.id)
      .execute();
    return;
  }
  const body = JSON.stringify(d.payload);
  let statusCode: number | null = null;
  let error: string | null = null;
  try {
    statusCode = await post(
      d.url,
      {
        'content-type': 'application/json',
        'user-agent': 'Heron-Claims-Webhooks/1.0',
        'heron-event': d.event_type,
        'heron-event-id': d.event_id,
        'heron-delivery': String(d.id),
        'heron-signature': signatureHeader(d.secret, body, ctx.now),
      },
      body,
    );
    if (statusCode < 200 || statusCode >= 300) error = `The endpoint answered HTTP ${statusCode}.`;
  } catch (err) {
    error = describeFailure(err);
  }
  webhookAttempts.inc({ result: error ? 'error' : 'delivered' });
  const finalAttempt = ctx.attempt >= ctx.maxAttempts;
  await db
    .updateTable('webhook_deliveries')
    .set((eb) => ({
      attempts: eb('attempts', '+', 1),
      last_status_code: statusCode,
      last_error: error ? error.slice(0, 1000) : null,
      last_attempt_at: ctx.now,
      status: error ? (finalAttempt ? 'failed' : 'pending') : 'delivered',
      delivered_at: error ? null : ctx.now,
    }))
    .where('id', '=', d.id)
    .execute();
  if (error) throw new Error(error);
}
