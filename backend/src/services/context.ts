import type { ApiKeyAccess, Role } from '../db/types.js';
import { forbidden } from '../lib/errors.js';

export interface SessionUser {
  id: number;
  orgId: number;
  email: string;
  name: string;
  role: Role;
  timezone: string;
}

export interface ApiKeyActor {
  id: number;
  orgId: number;
  name: string;
  prefix: string;
  access: ApiKeyAccess;
}

export type Actor =
  | { kind: 'user'; user: SessionUser }
  | { kind: 'api_key'; apiKey: ApiKeyActor }
  | { kind: 'system' };

/** Who is acting, for which organisation, and "now" (injectable so seeding and tests can set the clock). */
export interface Ctx {
  orgId: number;
  actor: Actor;
  now: Date;
}

export function userCtx(user: SessionUser, now: Date = new Date()): Ctx {
  return { orgId: user.orgId, actor: { kind: 'user', user }, now };
}

export function systemCtx(orgId: number, now: Date = new Date()): Ctx {
  return { orgId, actor: { kind: 'system' }, now };
}

export function actorLabel(actor: Actor): string {
  switch (actor.kind) {
    case 'user':
      return actor.user.name;
    case 'api_key':
      return `API key "${actor.apiKey.name}" (${actor.apiKey.prefix}…)`;
    case 'system':
      return 'System';
  }
}

export function actorUserId(actor: Actor): number | null {
  return actor.kind === 'user' ? actor.user.id : null;
}

export function actorApiKeyId(actor: Actor): number | null {
  return actor.kind === 'api_key' ? actor.apiKey.id : null;
}

/** The acting user, or 403 when the action needs a person (not an API key or the system). */
export function requireUserActor(ctx: Ctx): SessionUser {
  if (ctx.actor.kind !== 'user') throw forbidden('This action must be performed by a signed-in user.');
  return ctx.actor.user;
}

export function hasRole(ctx: Ctx, ...roles: Role[]): boolean {
  return ctx.actor.kind === 'user' && roles.includes(ctx.actor.user.role);
}
