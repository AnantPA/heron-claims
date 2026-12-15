import { getDb, type DbOrTrx } from '../db/db.js';
import type { Organisation } from '../db/types.js';
import { notFound } from '../lib/errors.js';
import type { Ctx } from './context.js';

export function serializeOrg(o: Organisation) {
  return { id: o.id, name: o.name, timezone: o.timezone, currency: o.currency, ackBusinessDays: o.ack_business_days };
}

export async function getOrg(orgId: number, db: DbOrTrx = getDb()): Promise<Organisation> {
  const org = await db.selectFrom('organisations').selectAll().where('id', '=', orgId).executeTakeFirst();
  if (!org) throw notFound('Organisation');
  return org;
}

export async function updateOrg(
  ctx: Ctx,
  input: { name?: string; timezone?: string; currency?: string; ackBusinessDays?: number },
): Promise<Organisation> {
  const values: Record<string, unknown> = {};
  if (input.name !== undefined) values.name = input.name;
  if (input.timezone !== undefined) values.timezone = input.timezone;
  if (input.currency !== undefined) values.currency = input.currency;
  if (input.ackBusinessDays !== undefined) values.ack_business_days = input.ackBusinessDays;
  if (Object.keys(values).length) {
    await getDb().updateTable('organisations').set(values).where('id', '=', ctx.orgId).execute();
  }
  return getOrg(ctx.orgId);
}
