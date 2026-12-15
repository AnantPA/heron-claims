import { sql } from 'kysely';
import { getDb, type DbOrTrx } from '../db/db.js';
import type { CoverType, Policy } from '../db/types.js';
import { decryptDob, encryptDob } from '../lib/crypto.js';
import { conflict, notFound } from '../lib/errors.js';
import { fromMinor, toMinor } from '../lib/money.js';
import { recordAudit } from './audit.js';
import type { Actor, Ctx } from './context.js';

/** Only Adjusters and Admins may see a policyholder's date of birth (identity checks). */
export function canSeeDob(actor: Actor): boolean {
  return actor.kind === 'user' && (actor.user.role === 'adjuster' || actor.user.role === 'admin');
}

export function serializePolicy(p: Policy, viewer: Actor) {
  return {
    id: p.id,
    policyNumber: p.policy_number,
    policyholderName: p.policyholder_name,
    coverType: p.cover_type,
    excess: fromMinor(toMinor(p.excess)),
    hasDateOfBirth: p.dob_encrypted !== null,
    ...(canSeeDob(viewer) && p.dob_encrypted ? { dateOfBirth: decryptDob(p.dob_encrypted) } : {}),
    updatedAt: p.updated_at.toISOString(),
  };
}

export async function getPolicy(orgId: number, id: number, db: DbOrTrx = getDb()): Promise<Policy> {
  const p = await db.selectFrom('policies').selectAll().where('org_id', '=', orgId).where('id', '=', id).executeTakeFirst();
  if (!p) throw notFound('Policy');
  return p;
}

export async function listPolicies(ctx: Ctx, q: { q?: string; page: number; pageSize: number }) {
  let query = getDb().selectFrom('policies').where('org_id', '=', ctx.orgId);
  if (q.q) {
    const term = `${q.q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
    query = query.where((eb) => eb.or([eb('policy_number', 'like', term), eb('policyholder_name', 'like', term), eb('policyholder_name', 'like', `% ${term}`)]));
  }
  const [rows, count] = await Promise.all([
    query.selectAll().orderBy('policy_number').limit(q.pageSize).offset((q.page - 1) * q.pageSize).execute(),
    query.select(sql<number>`COUNT(*)`.as('n')).executeTakeFirstOrThrow(),
  ]);
  return { items: rows.map((p) => serializePolicy(p, ctx.actor)), total: Number(count.n) };
}

export interface PolicyInput {
  policyNumber: string;
  policyholderName: string;
  dateOfBirth?: string | null;
  coverType: CoverType;
  excess: string;
}

function isDuplicate(err: unknown) {
  return (err as { code?: string })?.code === 'ER_DUP_ENTRY';
}

export async function createPolicy(ctx: Ctx, input: PolicyInput): Promise<Policy> {
  try {
    return await getDb().transaction().execute(async (trx) => {
      const res = await trx
        .insertInto('policies')
        .values({
          org_id: ctx.orgId,
          policy_number: input.policyNumber.trim(),
          policyholder_name: input.policyholderName.trim(),
          dob_encrypted: input.dateOfBirth ? encryptDob(input.dateOfBirth) : null,
          cover_type: input.coverType,
          excess: input.excess,
        })
        .executeTakeFirstOrThrow();
      const id = Number(res.insertId);
      if (input.dateOfBirth) {
        await recordAudit(trx, ctx, { entityType: 'policy_dob', entityId: id, action: 'dob_set', details: { policyNumber: input.policyNumber.trim() } });
      }
      return getPolicy(ctx.orgId, id, trx);
    });
  } catch (err) {
    if (isDuplicate(err)) throw conflict('policy_number_taken', 'A policy with this number already exists.');
    throw err;
  }
}

export async function updatePolicy(ctx: Ctx, id: number, input: Partial<PolicyInput>): Promise<Policy> {
  try {
    return await getDb().transaction().execute(async (trx) => {
      const existing = await getPolicy(ctx.orgId, id, trx);
      const values: Record<string, unknown> = {};
      if (input.policyNumber !== undefined) values.policy_number = input.policyNumber.trim();
      if (input.policyholderName !== undefined) values.policyholder_name = input.policyholderName.trim();
      if (input.coverType !== undefined) values.cover_type = input.coverType;
      if (input.excess !== undefined) values.excess = input.excess;
      let dobAction: 'dob_set' | 'dob_changed' | 'dob_removed' | null = null;
      if (input.dateOfBirth !== undefined) {
        const before = existing.dob_encrypted ? decryptDob(existing.dob_encrypted) : null;
        if ((input.dateOfBirth ?? null) !== before) {
          values.dob_encrypted = input.dateOfBirth ? encryptDob(input.dateOfBirth) : null;
          dobAction = !input.dateOfBirth ? 'dob_removed' : before ? 'dob_changed' : 'dob_set';
        }
      }
      if (Object.keys(values).length) await trx.updateTable('policies').set(values).where('id', '=', id).execute();
      if (dobAction) {
        await recordAudit(trx, ctx, {
          entityType: 'policy_dob',
          entityId: id,
          action: dobAction,
          details: { policyNumber: (values.policy_number as string) ?? existing.policy_number },
        });
      }
      return getPolicy(ctx.orgId, id, trx);
    });
  } catch (err) {
    if (isDuplicate(err)) throw conflict('policy_number_taken', 'A policy with this number already exists.');
    throw err;
  }
}
