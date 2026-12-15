import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import bcrypt from 'bcryptjs';
import { sql } from 'kysely';
import request from 'supertest';
import type { Express } from 'express';
import { createApp } from '../src/app.js';
import { getDb } from '../src/db/db.js';
import type { ApproverGroup, Claim, NewClaim, Organisation, Policy, Priority, Role, RuleCondition, User } from '../src/db/types.js';
import { getRedis } from '../src/lib/redis.js';

export const PASSWORD = 'Password123!';
const passwordHash = bcrypt.hashSync(PASSWORD, 4);

let app: Express | undefined;
export function testApp(): Express {
  app ??= createApp();
  return app;
}

const TABLES = [
  'audit_events',
  'exports',
  'jobs',
  'webhook_deliveries',
  'webhooks',
  'payments',
  'claim_comment_mentions',
  'claim_comments',
  'claim_messages',
  'claim_decisions',
  'claim_approvers',
  'claim_documents',
  'claims',
  'approval_rule_users',
  'approval_rules',
  'api_keys',
  'policies',
  'sessions',
  'users',
  'organisations',
];

/** Empties every table and the test Redis database. */
export async function resetDb(): Promise<void> {
  const db = getDb();
  await db.connection().execute(async (conn) => {
    await sql`SET FOREIGN_KEY_CHECKS = 0`.execute(conn);
    // DELETE is much faster than TRUNCATE (which recreates each InnoDB table) on these tiny tables.
    for (const t of TABLES) await sql`DELETE FROM ${sql.table(t)}`.execute(conn);
    await sql`SET FOREIGN_KEY_CHECKS = 1`.execute(conn);
  });
  await getRedis().flushdb();
}

let seq = 0;

export async function makeOrg(attrs: Partial<Pick<Organisation, 'name' | 'timezone' | 'currency' | 'ack_business_days'>> = {}) {
  const res = await getDb()
    .insertInto('organisations')
    .values({
      name: attrs.name ?? `Org ${++seq}`,
      timezone: attrs.timezone ?? 'Europe/London',
      currency: attrs.currency ?? 'GBP',
      ack_business_days: attrs.ack_business_days ?? 5,
    })
    .executeTakeFirstOrThrow();
  return getDb()
    .selectFrom('organisations')
    .selectAll()
    .where('id', '=', Number(res.insertId))
    .executeTakeFirstOrThrow();
}

export async function makeUser(orgId: number, role: Role, attrs: Partial<Pick<User, 'name' | 'email' | 'timezone' | 'active'>> = {}) {
  const n = ++seq;
  const res = await getDb()
    .insertInto('users')
    .values({
      org_id: orgId,
      email: attrs.email ?? `${role}${n}@test.local`,
      name: attrs.name ?? `${role[0].toUpperCase()}${role.slice(1)} ${n}`,
      role,
      timezone: attrs.timezone ?? 'Europe/London',
      password_hash: passwordHash,
      active: attrs.active ?? 1,
    })
    .executeTakeFirstOrThrow();
  return getDb().selectFrom('users').selectAll().where('id', '=', Number(res.insertId)).executeTakeFirstOrThrow();
}

/** A supertest agent signed in as the user (keeps the session cookie). */
export async function agentFor(user: { email: string }) {
  const agent = request.agent(testApp());
  const res = await agent.post('/api/auth/login').send({ email: user.email, password: PASSWORD });
  if (res.status !== 200) throw new Error(`Login failed for ${user.email}: ${res.status} ${JSON.stringify(res.body)}`);
  return agent;
}

export function samplePdf(name: string): Buffer {
  return readFileSync(join(import.meta.dirname, '..', 'samples', name));
}

export async function makePolicy(orgId: number, attrs: Partial<Pick<Policy, 'policy_number' | 'policyholder_name' | 'cover_type' | 'excess'>> = {}) {
  const n = ++seq;
  const res = await getDb()
    .insertInto('policies')
    .values({
      org_id: orgId,
      policy_number: attrs.policy_number ?? `POL-${n}`,
      policyholder_name: attrs.policyholder_name ?? `Holder ${n}`,
      cover_type: attrs.cover_type ?? 'Home',
      excess: attrs.excess ?? '250.00',
      dob_encrypted: null,
    })
    .executeTakeFirstOrThrow();
  return getDb().selectFrom('policies').selectAll().where('id', '=', Number(res.insertId)).executeTakeFirstOrThrow();
}

/**
 * Inserts a claim directly (form already read), ready to acknowledge unless overridden.
 * Defaults: received Saturday 2026-10-10 in London (deadline Monday 19th), incident 2026-10-03 (7 days before).
 */
export async function makeClaim(orgId: number, attrs: Partial<NewClaim> = {}): Promise<Claim> {
  const db = getDb();
  const org = await db.selectFrom('organisations').select('next_claim_number').where('id', '=', orgId).forUpdate().executeTakeFirstOrThrow();
  const number = org.next_claim_number;
  await db.updateTable('organisations').set({ next_claim_number: number + 1 }).where('id', '=', orgId).execute();
  const res = await db
    .insertInto('claims')
    .values({
      org_id: orgId,
      number,
      reference: `CLM-${String(number).padStart(6, '0')}`,
      received_at: new Date('2026-10-10T09:00:00Z'),
      received_date: '2026-10-10',
      ack_deadline_at: new Date('2026-10-19T22:59:59.999Z'),
      document_key: `orgs/${orgId}/claims/test-${number}.pdf`,
      document_name: 'claim.pdf',
      document_size: 1000,
      processing_status: 'completed',
      policy_number_text: 'HH-1',
      policyholder_name: 'Margaret Ellis',
      incident_date: '2026-10-03',
      amount_claimed: '1200.00',
      loss_type: 'Water damage',
      description: 'A hose split.',
      ...attrs,
    })
    .executeTakeFirstOrThrow();
  return db.selectFrom('claims').selectAll().where('id', '=', Number(res.insertId)).executeTakeFirstOrThrow();
}

/** Inserts an approval rule at the end of the org's order. */
export async function makeRule(
  orgId: number,
  attrs: Partial<{
    name: string;
    enabled: boolean;
    combinator: 'AND' | 'OR';
    conditions: RuleCondition[];
    outcome: 'require_approval' | 'auto_deny';
    approvalsRequired: number | null;
    approverGroup: ApproverGroup | null;
    priority: Priority | null;
    denyReason: string | null;
    userIds: number[];
  }> = {},
) {
  const db = getDb();
  const last = await db
    .selectFrom('approval_rules')
    .select((eb) => eb.fn.max('position').as('p'))
    .where('org_id', '=', orgId)
    .executeTakeFirst();
  const outcome = attrs.outcome ?? 'require_approval';
  const res = await db
    .insertInto('approval_rules')
    .values({
      org_id: orgId,
      name: attrs.name ?? `Rule ${++seq}`,
      position: Number(last?.p ?? 0) + 1,
      enabled: attrs.enabled === false ? 0 : 1,
      combinator: attrs.combinator ?? 'AND',
      conditions: JSON.stringify(attrs.conditions ?? [{ field: 'amount_claimed', operator: 'greater_than', value: '0.00' }]),
      outcome,
      approvals_required: outcome === 'auto_deny' ? null : (attrs.approvalsRequired ?? 1),
      approver_group: outcome === 'auto_deny' ? null : (attrs.approverGroup ?? 'adjusters'),
      priority: outcome === 'auto_deny' ? null : (attrs.priority ?? 'Normal'),
      deny_reason: outcome === 'auto_deny' ? (attrs.denyReason ?? 'Not covered') : null,
    })
    .executeTakeFirstOrThrow();
  const id = Number(res.insertId);
  for (const userId of attrs.userIds ?? []) await db.insertInto('approval_rule_users').values({ rule_id: id, user_id: userId }).execute();
  return id;
}

/** Queued emails as { to: email addresses, subject, text }. */
export async function emailJobs(): Promise<Array<{ to: string[]; subject: string; text: string }>> {
  const jobs = await getDb().selectFrom('jobs').select('payload').where('type', '=', 'send_email').orderBy('id').execute();
  return jobs.map((j) => {
    const p = j.payload as { to: Array<{ email: string }>; subject: string; text: string };
    return { to: p.to.map((t) => t.email), subject: p.subject, text: p.text };
  });
}
