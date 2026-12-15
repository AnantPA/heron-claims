import { getDb } from '../db/db.js';
import type { Role, User } from '../db/types.js';
import { conflict, notFound, unprocessable } from '../lib/errors.js';
import { hashPassword } from './auth.js';
import { requireUserActor, type Ctx } from './context.js';

export function serializeUser(u: User) {
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    role: u.role,
    timezone: u.timezone,
    active: Boolean(u.active),
    createdAt: u.created_at.toISOString(),
  };
}

export async function listUsers(ctx: Ctx) {
  const rows = await getDb().selectFrom('users').selectAll().where('org_id', '=', ctx.orgId).orderBy('name').execute();
  return rows.map(serializeUser);
}

/** Names and roles of everyone in the organisation (for filters, mentions, reassignment). */
export async function userDirectory(ctx: Ctx) {
  const rows = await getDb()
    .selectFrom('users')
    .select(['id', 'name', 'role', 'active'])
    .where('org_id', '=', ctx.orgId)
    .orderBy('name')
    .execute();
  return rows.map((u) => ({ id: u.id, name: u.name, role: u.role, active: Boolean(u.active) }));
}

export async function getUserInOrg(orgId: number, id: number): Promise<User> {
  const user = await getDb().selectFrom('users').selectAll().where('org_id', '=', orgId).where('id', '=', id).executeTakeFirst();
  if (!user) throw notFound('User');
  return user;
}

export async function createUser(
  ctx: Ctx,
  input: { email: string; name: string; role: Role; timezone: string; password: string },
): Promise<User> {
  const email = input.email.trim().toLowerCase();
  const exists = await getDb().selectFrom('users').select('id').where('email', '=', email).executeTakeFirst();
  if (exists) throw conflict('email_taken', 'A user with this email already exists.');
  const res = await getDb()
    .insertInto('users')
    .values({
      org_id: ctx.orgId,
      email,
      name: input.name.trim(),
      role: input.role,
      timezone: input.timezone,
      password_hash: await hashPassword(input.password),
    })
    .executeTakeFirstOrThrow();
  return getUserInOrg(ctx.orgId, Number(res.insertId));
}

export async function updateUser(
  ctx: Ctx,
  id: number,
  input: { name?: string; role?: Role; timezone?: string; active?: boolean; password?: string },
): Promise<User> {
  const me = requireUserActor(ctx);
  const user = await getUserInOrg(ctx.orgId, id);
  if (user.id === me.id && (input.active === false || (input.role && input.role !== user.role))) {
    throw unprocessable('cannot_change_self', 'You cannot deactivate yourself or change your own role.');
  }
  const values: Record<string, unknown> = {};
  if (input.name !== undefined) values.name = input.name.trim();
  if (input.role !== undefined) values.role = input.role;
  if (input.timezone !== undefined) values.timezone = input.timezone;
  if (input.active !== undefined) values.active = input.active ? 1 : 0;
  if (input.password !== undefined) values.password_hash = await hashPassword(input.password);
  await getDb().transaction().execute(async (trx) => {
    if (Object.keys(values).length) await trx.updateTable('users').set(values).where('id', '=', id).execute();
    // Deactivation, role or password changes end existing sessions.
    if (input.active === false || input.role !== undefined || input.password !== undefined) {
      if (user.id !== me.id) await trx.deleteFrom('sessions').where('user_id', '=', id).execute();
    }
  });
  return getUserInOrg(ctx.orgId, id);
}

export async function updateMe(ctx: Ctx, input: { name?: string; timezone?: string }): Promise<User> {
  const me = requireUserActor(ctx);
  const values: Record<string, unknown> = {};
  if (input.name !== undefined) values.name = input.name.trim();
  if (input.timezone !== undefined) values.timezone = input.timezone;
  if (Object.keys(values).length) await getDb().updateTable('users').set(values).where('id', '=', me.id).execute();
  return getUserInOrg(ctx.orgId, me.id);
}
