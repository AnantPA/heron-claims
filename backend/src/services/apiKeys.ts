import { getDb, withTransaction } from '../db/db.js';
import type { ApiKey, ApiKeyAccess } from '../db/types.js';
import { notFound } from '../lib/errors.js';
import { randomBase62, sha256Hex } from '../lib/crypto.js';
import { recordAudit } from './audit.js';
import { requireUserActor, type ApiKeyActor, type Ctx } from './context.js';

const KEY_RE = /^hk_[0-9A-Za-z]{40}$/;
/** last_used_at is written at most this often per key, so busy partners don't cause a write per request. */
const LAST_USED_EVERY_MS = 60_000;

function serialize(k: ApiKey, names: Map<number, string>) {
  const person = (id: number | null) => (id ? { id, name: names.get(id) ?? 'Unknown user' } : null);
  return {
    id: k.id,
    name: k.name,
    prefix: k.prefix,
    access: k.access,
    createdAt: k.created_at.toISOString(),
    createdBy: person(k.created_by_user_id),
    revokedAt: k.revoked_at?.toISOString() ?? null,
    revokedBy: person(k.revoked_by_user_id),
    lastUsedAt: k.last_used_at?.toISOString() ?? null,
  };
}

async function namesFor(keys: ApiKey[]) {
  const ids = [...new Set(keys.flatMap((k) => [k.created_by_user_id, k.revoked_by_user_id]).filter((x): x is number => x !== null))];
  if (!ids.length) return new Map<number, string>();
  const rows = await getDb().selectFrom('users').select(['id', 'name']).where('id', 'in', ids).execute();
  return new Map(rows.map((r) => [r.id, r.name]));
}

export async function listApiKeys(ctx: Ctx) {
  const keys = await getDb().selectFrom('api_keys').selectAll().where('org_id', '=', ctx.orgId).orderBy('created_at', 'desc').orderBy('id', 'desc').execute();
  const names = await namesFor(keys);
  return keys.map((k) => serialize(k, names));
}

/** Creates a key. The full key is returned only here; only its SHA-256 hash is stored. */
export async function createApiKey(ctx: Ctx, input: { name: string; access: ApiKeyAccess }) {
  const user = requireUserActor(ctx);
  const key = `hk_${randomBase62(40)}`;
  const prefix = key.slice(0, 10);
  const id = await withTransaction(async (trx) => {
    const res = await trx
      .insertInto('api_keys')
      .values({ org_id: ctx.orgId, name: input.name, prefix, key_hash: sha256Hex(key), access: input.access, created_by_user_id: user.id, created_at: ctx.now })
      .executeTakeFirstOrThrow();
    const keyId = Number(res.insertId);
    await recordAudit(trx, ctx, { entityType: 'api_key', entityId: keyId, action: 'api_key.created', details: { name: input.name, access: input.access, prefix } });
    return keyId;
  });
  const row = await getDb().selectFrom('api_keys').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
  return { key, apiKey: serialize(row, await namesFor([row])) };
}

export async function revokeApiKey(ctx: Ctx, id: number) {
  const user = requireUserActor(ctx);
  await withTransaction(async (trx) => {
    const k = await trx.selectFrom('api_keys').selectAll().where('org_id', '=', ctx.orgId).where('id', '=', id).forUpdate().executeTakeFirst();
    if (!k) throw notFound('API key');
    if (k.revoked_at) return;
    await trx.updateTable('api_keys').set({ revoked_at: ctx.now, revoked_by_user_id: user.id }).where('id', '=', id).execute();
    await recordAudit(trx, ctx, { entityType: 'api_key', entityId: id, action: 'api_key.revoked', details: { name: k.name, prefix: k.prefix } });
  });
  const row = await getDb().selectFrom('api_keys').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
  return serialize(row, await namesFor([row]));
}

/** The key's identity if it exists and isn't revoked; null otherwise. */
export async function authenticateApiKey(raw: string, now: Date = new Date()): Promise<ApiKeyActor | null> {
  if (!KEY_RE.test(raw)) return null;
  const db = getDb();
  const k = await db.selectFrom('api_keys').selectAll().where('key_hash', '=', sha256Hex(raw)).where('revoked_at', 'is', null).executeTakeFirst();
  if (!k) return null;
  if (!k.last_used_at || now.getTime() - k.last_used_at.getTime() > LAST_USED_EVERY_MS) {
    await db.updateTable('api_keys').set({ last_used_at: now }).where('id', '=', k.id).execute();
  }
  return { id: k.id, orgId: k.org_id, name: k.name, prefix: k.prefix, access: k.access };
}
