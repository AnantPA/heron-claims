import { sql } from 'kysely';
import { DateTime } from 'luxon';
import { closeDb, getDb } from '../db/db.js';
import type { ClaimState, CoverType, LossType, Priority, Role } from '../db/types.js';
import { sha256Hex } from '../lib/crypto.js';
import { closeMailer } from '../lib/mailer.js';
import { closeRedis, getRedis } from '../lib/redis.js';
import { ruleInputSchema } from '../rules/schema.js';
import { recordAudit } from '../services/audit.js';
import { ensureBucket } from '../lib/s3.js';
import { localDate } from '../lib/time.js';
import { toSessionUser } from '../services/auth.js';
import { approve, reassign, setSettlementAmount } from '../services/claims/approvals.js';
import { createClaim } from '../services/claims/create.js';
import { runExtraction } from '../services/claims/extract.js';
import { markSettled, recordPayment } from '../services/claims/payments.js';
import { updateClaimValues } from '../services/claims/values.js';
import { acknowledge, deny, requestInformation, respond } from '../services/claims/workflow.js';
import { addComment } from '../services/comments.js';
import { type ApiKeyActor, type Ctx, type SessionUser, userCtx } from '../services/context.js';
import { createPolicy } from '../services/policies.js';
import { createRule } from '../services/rules.js';
import { createUser } from '../services/users.js';
import { deferNewJobs } from '../services/jobs.js';
import { createWebhook } from '../services/webhooks.js';
import { makeClaimPdf, makeImageOnlyPdf } from './pdfFixtures.js';

/**
 * Demo data: wipes every table, then builds two organisations with every role, policies, approval
 * rules, API keys, a webhook and claims in every state. Claims are driven through the real services
 * with the clock set in the past, so history, deadlines, reports and audit entries are all genuine.
 */

export const PASSWORD = 'Password123!';

/** Fixed demo keys so the README can list them. Format matches generated keys: hk_ + 40 base62 characters. */
export const DEMO_KEYS = {
  harbourReadWrite: demoKey('HarbourReadWrite'),
  harbourRead: demoKey('HarbourReadOnly'),
  lakesideReadWrite: demoKey('LakesideReadWrite'),
  lakesideRead: demoKey('LakesideReadOnly'),
};
function demoKey(label: string) {
  return `hk_${label.padEnd(40, '0')}`;
}

type Outcome =
  | 'reported'
  | 'reported_missing_amount'
  | 'overdue'
  | 'failed'
  | 'assessment'
  | 'assessment_half_approved'
  | 'info_requested'
  | 'info_answered'
  | 'denied'
  | 'auto_denied'
  | 'approved'
  | 'partly_paid'
  | 'settled'
  | 'settled_zero';

interface ClaimSpec {
  daysAgo: number;
  policy: number; // index into the org's policies
  incidentDaysBefore: number;
  amount: string;
  lossType: LossType | null; // null: the form has no "type of loss" line, so the type is suggested from the description
  description: string;
  outcome: Outcome;
  lateAck?: boolean;
  viaApi?: boolean;
  comment?: boolean;
}

interface OrgSeed {
  name: string;
  timezone: string;
  currency: string;
  ackDays: number;
  domain: string;
  currencyLabel: string;
  users: Array<{ key: string; name: string; role: Role; timezone?: string }>;
  policies: Array<{ number: string; holder: string; dob: string | null; cover: CoverType; excess: string }>;
  keys: Array<{ name: string; key: string; access: 'read' | 'read_write' }>;
  claims: ClaimSpec[];
}

const D = {
  pipe: 'The pipe under the kitchen sink split overnight and water soaked through the floor into the room below. A plumber repaired the pipe the next morning; the ceiling and flooring need replacing.',
  washer: 'The washing machine hose came loose while we were out and flooded the utility room and hallway. Skirting boards, flooring and the machine itself are damaged.',
  tank: 'A leak from the hot water tank in the loft went unnoticed for several days. Water stained the bedroom ceiling below and damaged plaster and carpets.',
  burglary: 'Someone broke in through the back door while we were away for the weekend. A laptop, two bicycles and jewellery were stolen. Police crime reference attached.',
  bike: 'My bicycle was stolen from the locked shed in the back garden. The padlock was cut. Reported to the police the same day.',
  stolenCar: 'Thieves forced the garage door and took power tools and garden equipment. The door lock and frame were broken.',
  kitchenFire: 'A pan fire in the kitchen spread to the extractor hood and wall cupboards. The fire brigade attended. Smoke damage throughout the ground floor.',
  candle: 'A candle set light to the living room curtains. The curtains, a sofa and the wall were burned before we put it out.',
  storm: 'High winds during the storm lifted roof tiles and broke the fence panels along the side of the garden. Rain came in through the roof into the loft.',
  tree: 'A tree from the neighbouring garden fell in the gale and damaged the conservatory roof and garden wall.',
  tv: 'Our child knocked the television off its stand while playing. The screen is cracked and the set no longer works.',
  laptop: 'I spilled a cup of coffee over my laptop and it will not turn on. A repair shop says the motherboard is ruined.',
  tenant: 'The tenant reported that the bathroom ceiling collapsed after a leak from the flat above. The flat is not habitable until repaired.',
  tenantDamage: 'At the end of the tenancy we found broken kitchen units and a damaged door, beyond normal wear.',
  ring: 'An engagement ring went missing from the bedroom after a party at the house. We think it was taken by a guest.',
  frozen: 'A pipe in the garage froze and burst during the cold snap, flooding the garage and ruining stored furniture.',
};

const HARBOUR: OrgSeed = {
  name: 'Harbour Mutual',
  timezone: 'Europe/London',
  currency: 'GBP',
  ackDays: 5,
  domain: 'harbour.example',
  currencyLabel: '£',
  users: [
    { key: 'admin', name: 'Amara Okafor', role: 'admin' },
    { key: 'admin2', name: 'Rhys Morgan', role: 'admin' },
    { key: 'handler', name: 'Hannah Price', role: 'handler' },
    { key: 'handler2', name: 'Owen Hughes', role: 'handler', timezone: 'Europe/Dublin' },
    { key: 'adjuster', name: 'Priya Nair', role: 'adjuster' },
    { key: 'adjuster2', name: 'Daniel Clarke', role: 'adjuster' },
    { key: 'adjuster3', name: 'Grace Whitfield', role: 'adjuster', timezone: 'America/New_York' },
  ],
  policies: [
    { number: 'HM-1004211', holder: 'Helen Marsh', dob: '1968-04-12', cover: 'Home', excess: '250.00' },
    { number: 'HM-1004388', holder: 'Tom Whitaker', dob: '1979-09-30', cover: 'Contents', excess: '100.00' },
    { number: 'HM-1005120', holder: 'Sarah Lindqvist', dob: '1985-01-17', cover: 'Home', excess: '500.00' },
    { number: 'HM-1005543', holder: 'James Okonjo', dob: '1990-06-02', cover: 'Contents', excess: '150.00' },
    { number: 'HM-1006017', holder: 'Margaret Doyle', dob: '1952-11-23', cover: 'Home', excess: '250.00' },
    { number: 'HM-1006230', holder: 'Northgate Lettings Ltd', dob: null, cover: 'Landlord', excess: '350.00' },
    { number: 'HM-1006455', holder: 'Arjun Mehta', dob: '1983-03-08', cover: 'Contents', excess: '100.00' },
    { number: 'HM-1007002', holder: 'Chloe Barnes', dob: '1996-12-01', cover: 'Home', excess: '300.00' },
    { number: 'HM-1007316', holder: 'Riverside Property Co', dob: null, cover: 'Landlord', excess: '500.00' },
    { number: 'HM-1007790', holder: 'Fiona MacLeod', dob: '1974-07-19', cover: 'Home', excess: '250.00' },
    { number: 'HM-1008144', holder: 'Peter Szabo', dob: '1961-02-26', cover: 'Contents', excess: '100.00' },
    { number: 'HM-1008420', holder: 'Lucy Ashworth', dob: '1988-10-05', cover: 'Home', excess: '1000.00' },
  ],
  keys: [
    { name: 'Broker portal (demo)', key: DEMO_KEYS.harbourReadWrite, access: 'read_write' },
    { name: 'Reporting dashboard (demo)', key: DEMO_KEYS.harbourRead, access: 'read' },
  ],
  claims: [
    // Four months ago: settled, paid, a few acknowledged late.
    { daysAgo: 118, policy: 0, incidentDaysBefore: 5, amount: '2145.00', lossType: 'Water damage', description: D.pipe, outcome: 'settled' },
    { daysAgo: 114, policy: 1, incidentDaysBefore: 2, amount: '1320.00', lossType: null, description: D.bike, outcome: 'settled', lateAck: true },
    { daysAgo: 109, policy: 4, incidentDaysBefore: 9, amount: '6800.00', lossType: 'Fire', description: D.kitchenFire, outcome: 'settled' },
    { daysAgo: 104, policy: 11, incidentDaysBefore: 3, amount: '640.00', lossType: 'Accidental damage', description: D.tv, outcome: 'settled_zero' },
    { daysAgo: 99, policy: 2, incidentDaysBefore: 400, amount: '3900.00', lossType: 'Water damage', description: D.tank, outcome: 'auto_denied' },
    { daysAgo: 96, policy: 7, incidentDaysBefore: 4, amount: '12500.00', lossType: 'Storm', description: D.storm, outcome: 'settled' },
    // Three months ago.
    { daysAgo: 88, policy: 3, incidentDaysBefore: 6, amount: '7400.00', lossType: 'Theft', description: D.burglary, outcome: 'settled' },
    { daysAgo: 84, policy: 5, incidentDaysBefore: 10, amount: '4300.00', lossType: 'Water damage', description: D.tenant, outcome: 'settled' },
    { daysAgo: 80, policy: 9, incidentDaysBefore: 2, amount: '980.00', lossType: null, description: D.laptop, outcome: 'denied', lateAck: true },
    { daysAgo: 76, policy: 6, incidentDaysBefore: 3, amount: '1150.00', lossType: 'Theft', description: D.stolenCar, outcome: 'settled', viaApi: true },
    { daysAgo: 71, policy: 0, incidentDaysBefore: 14, amount: '2950.00', lossType: 'Storm', description: D.tree, outcome: 'partly_paid' },
    { daysAgo: 67, policy: 10, incidentDaysBefore: 1, amount: '460.00', lossType: 'Fire', description: D.candle, outcome: 'settled' },
    // Two months ago.
    { daysAgo: 60, policy: 8, incidentDaysBefore: 7, amount: '5600.00', lossType: 'Accidental damage', description: D.tenantDamage, outcome: 'approved' },
    { daysAgo: 56, policy: 4, incidentDaysBefore: 3, amount: '3100.00', lossType: 'Water damage', description: D.washer, outcome: 'partly_paid', lateAck: true },
    { daysAgo: 52, policy: 1, incidentDaysBefore: 5, amount: '8900.00', lossType: 'Theft', description: D.ring, outcome: 'denied', comment: true },
    { daysAgo: 47, policy: 7, incidentDaysBefore: 2, amount: '15800.00', lossType: 'Fire', description: D.kitchenFire, outcome: 'approved' },
    { daysAgo: 43, policy: 9, incidentDaysBefore: 8, amount: '2250.00', lossType: 'Storm', description: D.storm, outcome: 'settled' },
    { daysAgo: 40, policy: 6, incidentDaysBefore: 4, amount: '720.00', lossType: 'Accidental damage', description: D.laptop, outcome: 'settled' },
    // Last month.
    { daysAgo: 33, policy: 2, incidentDaysBefore: 6, amount: '4850.00', lossType: 'Water damage', description: D.frozen, outcome: 'approved', comment: true },
    { daysAgo: 29, policy: 11, incidentDaysBefore: 2, amount: '18450.00', lossType: 'Storm', description: D.tree, outcome: 'assessment_half_approved' },
    { daysAgo: 26, policy: 3, incidentDaysBefore: 3, amount: '6200.00', lossType: 'Theft', description: D.burglary, outcome: 'info_requested', comment: true },
    { daysAgo: 23, policy: 5, incidentDaysBefore: 9, amount: '2700.00', lossType: 'Water damage', description: D.tenant, outcome: 'assessment' },
    { daysAgo: 20, policy: 10, incidentDaysBefore: 1, amount: '1890.00', lossType: null, description: D.washer, outcome: 'info_answered' },
    { daysAgo: 17, policy: 0, incidentDaysBefore: 2, amount: '3350.00', lossType: 'Fire', description: D.candle, outcome: 'assessment' },
    { daysAgo: 15, policy: 8, incidentDaysBefore: 5, amount: '9700.00', lossType: 'Water damage', description: D.tenant, outcome: 'assessment' },
    // The last two weeks: some still waiting to be acknowledged, one overdue, one unreadable form.
    { daysAgo: 12, policy: 9, incidentDaysBefore: 3, amount: '1240.00', lossType: 'Theft', description: D.bike, outcome: 'overdue' },
    { daysAgo: 10, policy: 6, incidentDaysBefore: 2, amount: '0', lossType: null, description: '', outcome: 'failed' },
    { daysAgo: 9, policy: 2, incidentDaysBefore: 4, amount: '2600.00', lossType: 'Storm', description: D.storm, outcome: 'assessment' },
    { daysAgo: 7, policy: 4, incidentDaysBefore: 1, amount: '530.00', lossType: 'Accidental damage', description: D.tv, outcome: 'info_requested' },
    { daysAgo: 4, policy: 1, incidentDaysBefore: 2, amount: '11200.00', lossType: 'Theft', description: D.burglary, outcome: 'assessment' },
    { daysAgo: 3, policy: 7, incidentDaysBefore: 1, amount: '3480.00', lossType: 'Water damage', description: D.pipe, outcome: 'reported' },
    { daysAgo: 2, policy: 3, incidentDaysBefore: 1, amount: '0', lossType: 'Water damage', description: D.washer, outcome: 'reported_missing_amount' },
    { daysAgo: 1, policy: 10, incidentDaysBefore: 1, amount: '890.00', lossType: null, description: D.bike, outcome: 'reported', viaApi: true },
    { daysAgo: 1, policy: 5, incidentDaysBefore: 3, amount: '4120.00', lossType: 'Water damage', description: D.tenant, outcome: 'reported' },
    { daysAgo: 0, policy: 11, incidentDaysBefore: 2, amount: '2275.00', lossType: 'Storm', description: D.tree, outcome: 'reported' },
  ],
};

const LAKESIDE: OrgSeed = {
  name: 'Lakeside Insurance',
  timezone: 'America/New_York',
  currency: 'USD',
  ackDays: 3,
  domain: 'lakeside.example',
  currencyLabel: '$',
  users: [
    { key: 'admin', name: 'Marcus Reed', role: 'admin' },
    { key: 'handler', name: 'Elena Torres', role: 'handler' },
    { key: 'adjuster', name: 'Jordan Blake', role: 'adjuster' },
    { key: 'adjuster2', name: 'Kim Nguyen', role: 'adjuster', timezone: 'America/Chicago' },
  ],
  policies: [
    { number: 'LI-5520018', holder: 'Robert Fields', dob: '1971-05-14', cover: 'Home', excess: '500.00' },
    { number: 'LI-5520342', holder: 'Maria Gonzalez', dob: '1987-08-22', cover: 'Contents', excess: '250.00' },
    { number: 'LI-5521007', holder: 'Lakeview Rentals LLC', dob: null, cover: 'Landlord', excess: '1000.00' },
    { number: 'LI-5521450', holder: 'Daniel Kim', dob: '1993-02-11', cover: 'Home', excess: '500.00' },
    { number: 'LI-5521873', holder: 'Susan Patterson', dob: '1958-12-03', cover: 'Contents', excess: '250.00' },
    { number: 'LI-5522190', holder: 'Anthony Russo', dob: '1980-10-29', cover: 'Home', excess: '750.00' },
  ],
  keys: [
    { name: 'Agency integration (demo)', key: DEMO_KEYS.lakesideReadWrite, access: 'read_write' },
    { name: 'BI export (demo)', key: DEMO_KEYS.lakesideRead, access: 'read' },
  ],
  claims: [
    { daysAgo: 110, policy: 0, incidentDaysBefore: 4, amount: '8200.00', lossType: 'Storm', description: D.storm, outcome: 'settled' },
    { daysAgo: 95, policy: 1, incidentDaysBefore: 2, amount: '1450.00', lossType: 'Theft', description: D.bike, outcome: 'settled', lateAck: true },
    { daysAgo: 81, policy: 3, incidentDaysBefore: 6, amount: '22400.00', lossType: 'Fire', description: D.kitchenFire, outcome: 'partly_paid' },
    { daysAgo: 66, policy: 2, incidentDaysBefore: 12, amount: '5300.00', lossType: 'Water damage', description: D.tenant, outcome: 'settled' },
    { daysAgo: 52, policy: 4, incidentDaysBefore: 3, amount: '640.00', lossType: 'Accidental damage', description: D.laptop, outcome: 'settled_zero' },
    { daysAgo: 38, policy: 5, incidentDaysBefore: 250, amount: '3900.00', lossType: 'Water damage', description: D.frozen, outcome: 'auto_denied' },
    { daysAgo: 30, policy: 0, incidentDaysBefore: 5, amount: '2750.00', lossType: 'Water damage', description: D.pipe, outcome: 'approved', comment: true },
    { daysAgo: 21, policy: 3, incidentDaysBefore: 2, amount: '4100.00', lossType: 'Fire', description: D.candle, outcome: 'assessment_half_approved' },
    { daysAgo: 14, policy: 1, incidentDaysBefore: 1, amount: '1980.00', lossType: 'Theft', description: D.burglary, outcome: 'info_requested' },
    { daysAgo: 8, policy: 5, incidentDaysBefore: 3, amount: '3600.00', lossType: 'Storm', description: D.tree, outcome: 'overdue' },
    { daysAgo: 4, policy: 4, incidentDaysBefore: 2, amount: '760.00', lossType: 'Accidental damage', description: D.tv, outcome: 'assessment' },
    { daysAgo: 1, policy: 2, incidentDaysBefore: 1, amount: '3150.00', lossType: 'Water damage', description: D.washer, outcome: 'reported' },
  ],
};

// ---------------------------------------------------------------------------------------------

const log = (msg: string) => console.log(msg);

async function wipe() {
  await getDb()
    .connection()
    .execute(async (db) => {
      const { rows } = await sql<{ t: string }>`
        SELECT table_name AS t FROM information_schema.tables
        WHERE table_schema = DATABASE() AND table_type = 'BASE TABLE' AND table_name <> 'schema_migrations'`.execute(db);
      await sql`SET FOREIGN_KEY_CHECKS = 0`.execute(db);
      try {
        for (const { t } of rows) await sql`TRUNCATE TABLE ${sql.table(t)}`.execute(db);
      } finally {
        await sql`SET FOREIGN_KEY_CHECKS = 1`.execute(db);
      }
    });
  // Rate-limit counters belong to keys that no longer exist.
  const redis = getRedis();
  const stale = await redis.keys('public-api*');
  if (stale.length) await redis.del(...stale);
}

interface SeededOrg {
  id: number;
  seed: OrgSeed;
  users: Record<string, SessionUser>;
  policies: Array<{ id: number; number: string; holder: string }>;
  apiKey: ApiKeyActor;
}

/** A time on a given day in the organisation's timezone, `daysAgo` days before now (never in the future). */
function localTime(tz: string, daysAgo: number, hour: number, minute: number): Date {
  const t = DateTime.now().setZone(tz).minus({ days: daysAgo }).set({ hour, minute, second: 0, millisecond: 0 });
  const d = t.toJSDate();
  return d.getTime() > Date.now() ? new Date(Date.now() - 60 * 60_000) : d;
}

function addHours(d: Date, hours: number): Date {
  const out = new Date(d.getTime() + hours * 3_600_000);
  return out.getTime() > Date.now() ? new Date(Date.now() - 5 * 60_000) : out;
}

async function seedOrg(seed: OrgSeed, now: Date): Promise<SeededOrg> {
  const db = getDb();
  const res = await db
    .insertInto('organisations')
    .values({ name: seed.name, timezone: seed.timezone, currency: seed.currency, ack_business_days: seed.ackDays })
    .executeTakeFirstOrThrow();
  const orgId = Number(res.insertId);
  const setupAt = new Date(now.getTime() - 130 * 86_400_000);
  const system: Ctx = { orgId, actor: { kind: 'system' }, now: setupAt };

  const users: Record<string, SessionUser> = {};
  for (const u of seed.users) {
    const email = `${u.key}@${seed.domain}`;
    const row = await createUser(system, { email, name: u.name, role: u.role, timezone: u.timezone ?? seed.timezone, password: PASSWORD });
    users[u.key] = toSessionUser(row);
  }
  const adminCtx = userCtx(users.admin, setupAt);

  const policies: SeededOrg['policies'] = [];
  for (const p of seed.policies) {
    const row = await createPolicy(adminCtx, { policyNumber: p.number, policyholderName: p.holder, dateOfBirth: p.dob, coverType: p.cover, excess: p.excess });
    policies.push({ id: row.id, number: p.number, holder: p.holder });
  }

  let apiKey: ApiKeyActor | undefined;
  for (const k of seed.keys) {
    const r = await db
      .insertInto('api_keys')
      .values({ org_id: orgId, name: k.name, prefix: k.key.slice(0, 10), key_hash: sha256Hex(k.key), access: k.access, created_by_user_id: users.admin.id, created_at: setupAt })
      .executeTakeFirstOrThrow();
    const id = Number(r.insertId);
    await recordAudit(db, adminCtx, { entityType: 'api_key', entityId: id, action: 'api_key.created', details: { name: k.name, access: k.access, prefix: k.key.slice(0, 10) } });
    if (k.access === 'read_write') apiKey = { id, orgId, name: k.name, prefix: k.key.slice(0, 10), access: k.access };
  }

  return { id: orgId, seed, users, policies, apiKey: apiKey! };
}

async function seedRules(org: SeededOrg, now: Date) {
  const ctx = userCtx(org.users.admin, new Date(now.getTime() - 125 * 86_400_000));
  const rule = (input: Record<string, unknown>) => createRule(ctx, ruleInputSchema.parse(input));
  if (org.seed.name === HARBOUR.name) {
    await rule({
      name: 'Late reporting',
      combinator: 'AND',
      conditions: [{ field: 'days_from_incident', operator: 'greater_than', value: 180 }],
      outcome: 'auto_deny',
      denyReason: 'The incident was reported more than 180 days after it happened, outside the notification period in the policy terms.',
    });
    await rule({
      name: 'Theft over £5,000',
      combinator: 'AND',
      conditions: [
        { field: 'loss_type', operator: 'equals', value: 'Theft' },
        { field: 'amount_claimed', operator: 'greater_than', value: '5000' },
      ],
      outcome: 'require_approval',
      approvalsRequired: 2,
      approverGroup: 'users',
      approverUserIds: [org.users.adjuster.id, org.users.admin2.id],
      priority: 'High' satisfies Priority,
    });
    await rule({
      name: 'Large claims',
      combinator: 'OR',
      conditions: [{ field: 'amount_claimed', operator: 'greater_than', value: '10000' }],
      outcome: 'require_approval',
      approvalsRequired: 2,
      approverGroup: 'adjusters',
      priority: 'Urgent',
    });
    await rule({
      name: 'Landlord policies',
      combinator: 'AND',
      conditions: [{ field: 'cover_type', operator: 'equals', value: 'Landlord' }],
      outcome: 'require_approval',
      approvalsRequired: 1,
      approverGroup: 'admins',
      priority: 'Normal',
    });
    await rule({
      name: 'Storm and fire, quick payout',
      enabled: false,
      combinator: 'AND',
      conditions: [
        { field: 'loss_type', operator: 'in', value: ['Storm', 'Fire'] },
        { field: 'amount_claimed', operator: 'less_than', value: '1000' },
      ],
      outcome: 'require_approval',
      approvalsRequired: 1,
      approverGroup: 'adjusters',
      priority: 'Low',
    });
  } else {
    await rule({
      name: 'Late reporting',
      combinator: 'AND',
      conditions: [{ field: 'days_from_incident', operator: 'greater_than', value: 180 }],
      outcome: 'auto_deny',
      denyReason: 'Reported more than 180 days after the incident.',
    });
    await rule({
      name: 'Fire claims',
      combinator: 'AND',
      conditions: [{ field: 'loss_type', operator: 'equals', value: 'Fire' }],
      outcome: 'require_approval',
      approvalsRequired: 2,
      approverGroup: 'adjusters',
      priority: 'High',
    });
  }
}

function formLines(org: SeededOrg, spec: ClaimSpec, receivedAt: Date): string[] {
  const p = org.policies[spec.policy];
  const incident = DateTime.fromJSDate(receivedAt).setZone(org.seed.timezone).minus({ days: spec.incidentDaysBefore });
  const lines = [
    `${org.seed.name} - Home insurance claim form`,
    `Policy number: ${p.number}`,
    `Policyholder: ${p.holder}`,
    `Date of incident: ${incident.toFormat('d LLLL yyyy')}`,
  ];
  if (spec.outcome !== 'reported_missing_amount') {
    const amount = Number(spec.amount).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    lines.push(`Amount claimed: ${org.seed.currencyLabel}${amount}`);
  }
  if (spec.lossType) lines.push(`Type of loss: ${spec.lossType}`);
  lines.push('Description of what happened:', spec.description, '', 'I declare that the information above is true and complete.');
  return lines;
}

async function versionOf(id: number) {
  return (await getDb().selectFrom('claims').select('version').where('id', '=', id).executeTakeFirstOrThrow()).version;
}

async function claimRow(id: number) {
  return getDb().selectFrom('claims').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
}

/** The people who can approve this claim right now (named approvers, or everyone in the group). */
async function approversFor(org: SeededOrg, id: number): Promise<SessionUser[]> {
  const c = await claimRow(id);
  const all = Object.values(org.users);
  if (c.approver_group === 'users') {
    const named = await getDb().selectFrom('claim_approvers').select('user_id').where('claim_id', '=', id).execute();
    const ids = new Set(named.map((r) => r.user_id));
    return all.filter((u) => ids.has(u.id));
  }
  const role = c.approver_group === 'admins' ? 'admin' : 'adjuster';
  return all.filter((u) => u.role === role && u.id !== c.acknowledged_by_user_id);
}

async function seedClaim(org: SeededOrg, spec: ClaimSpec, index: number) {
  const tz = org.seed.timezone;
  const receivedAt = localTime(tz, spec.daysAgo, 8 + (index % 9), (index * 17) % 60);
  const handler = index % 3 === 0 && org.users.handler2 ? org.users.handler2 : org.users.handler;
  const admin = org.users.admin;
  const creator: Ctx = spec.viaApi
    ? { orgId: org.id, actor: { kind: 'api_key', apiKey: org.apiKey }, now: receivedAt }
    : userCtx(handler, receivedAt);

  const file = spec.outcome === 'failed' ? await makeImageOnlyPdf() : await makeClaimPdf(formLines(org, spec, receivedAt));
  const fileName = spec.outcome === 'failed' ? 'scan-0042.pdf' : `claim-form-${org.policies[spec.policy].number}.pdf`;
  const claim = await createClaim(creator, { file, fileName, mimeType: 'application/pdf', externalReference: spec.viaApi ? `BRK-${7000 + index}` : null });
  const id = claim.id;
  await runExtraction(id);
  if (spec.outcome === 'failed') return;

  let t = addHours(receivedAt, 0.5 + (index % 4));
  const as = (user: SessionUser) => userCtx(user, t);

  // The handler links the suggested policy (and fills in anything the form didn't say).
  const read = await claimRow(id);
  if (spec.outcome === 'reported' && index % 2 === 1) return; // leave a few untouched, as they arrive
  await updateClaimValues(as(handler), id, {
    version: await versionOf(id),
    policyId: read.suggested_policy_id ?? org.policies[spec.policy].id,
    ...(spec.outcome === 'reported_missing_amount' ? {} : read.amount_claimed ? {} : { values: { amountClaimed: spec.amount } }),
  });
  if (spec.outcome === 'reported' || spec.outcome === 'reported_missing_amount' || spec.outcome === 'overdue') return;

  // Acknowledge: normally within a day; "late" ones after the deadline passed.
  t = spec.lateAck ? addHours(read.ack_deadline_at, 20) : addHours(t, 18 + (index % 5) * 3);
  await acknowledge(as(handler), id, { version: await versionOf(id) });
  if (spec.outcome === 'auto_denied') return;

  const approvers = await approversFor(org, id);
  const first = approvers[0];
  t = addHours(t, 26 + (index % 3) * 20);

  if (spec.comment) {
    await addComment(as(first), id, `@[${handler.name}](${handler.id}) could you check the photos and repair quote are attached before I approve?`);
    t = addHours(t, 3);
    await addComment(as(handler), id, `@[${first.name}](${first.id}) yes, both are on the form's second page. The contractor's quote is dated the day after the incident.`);
    t = addHours(t, 5);
  }

  if (spec.outcome === 'assessment') return;
  if (spec.outcome === 'info_requested' || spec.outcome === 'info_answered') {
    await requestInformation(as(first), id, {
      version: await versionOf(id),
      question: 'Please send the repair invoice and photos of the damage taken before the repair.',
    });
    if (spec.outcome === 'info_requested') return;
    t = addHours(t, 30);
    await respond(as(handler), id, {
      version: await versionOf(id),
      answer: 'The policyholder emailed the invoice (£1,640 parts and labour) and six photos; they are attached to the file on our side.',
    });
    return;
  }
  if (spec.outcome === 'denied') {
    await deny(as(first), id, {
      version: await versionOf(id),
      reason: 'The policy excludes items taken by a guest invited into the home, and accidental damage to portable electronics is not covered.',
    });
    return;
  }

  // Approval path. The settlement amount is a little under what was claimed; "zero" claims settle at the excess.
  const policyExcess = Number((await getDb().selectFrom('policies').select('excess').where('id', '=', org.policies[spec.policy].id).executeTakeFirstOrThrow()).excess);
  const settlement = spec.outcome === 'settled_zero' ? policyExcess.toFixed(2) : (Math.round(Number(spec.amount) * 0.92) + 0).toFixed(2);
  await setSettlementAmount(as(first), id, { version: await versionOf(id), amount: settlement });
  const needed = (await claimRow(id)).approvals_required ?? 1;
  const approving = spec.outcome === 'assessment_half_approved' ? approvers.slice(0, 1) : approvers.slice(0, needed);
  if (approving.length < (spec.outcome === 'assessment_half_approved' ? 1 : needed)) {
    throw new Error(`Seed: not enough approvers for claim ${claim.reference}`);
  }
  for (const u of approving) {
    t = addHours(t, 4);
    await approve(as(u), id, { version: await versionOf(id) });
  }
  if (spec.outcome === 'assessment_half_approved') {
    // An Admin hands the second approval to a named colleague.
    if (org.seed.name === HARBOUR.name) {
      t = addHours(t, 2);
      const named = [approving[0].id, org.users.adjuster3.id];
      await reassign(as(admin), id, { version: await versionOf(id), userIds: named });
    }
    return;
  }
  if (spec.outcome === 'approved') return;

  const approved = await claimRow(id);
  if (spec.outcome === 'settled_zero') {
    t = addHours(t, 24);
    await markSettled(as(admin), id, { version: await versionOf(id) });
    return;
  }
  const payable = Number(approved.amount_payable);
  const payDate = () => localDate(t, tz);
  const payer: Ctx = spec.viaApi ? { orgId: org.id, actor: { kind: 'api_key', apiKey: org.apiKey }, now: t } : as(admin);
  t = addHours(t, 48 + (index % 4) * 24);
  if (spec.outcome === 'partly_paid') {
    const part = (Math.round(payable * 0.6 * 100) / 100).toFixed(2);
    await recordPayment({ ...payer, now: t }, id, { version: await versionOf(id), amount: part, date: payDate(), reference: `PAY-${org.seed.currency}-${10_000 + index * 7}` });
    return;
  }
  await recordPayment({ ...payer, now: t }, id, { version: await versionOf(id), amount: payable.toFixed(2), date: payDate(), reference: `PAY-${org.seed.currency}-${10_000 + index * 7}` });
}

async function main() {
  const started = Date.now();
  await ensureBucket();
  log('Clearing existing data…');
  await wipe();
  const now = new Date();
  // Emails, webhooks and form reading queued while replaying months of history describe the past.
  // Hold them so a running worker never sends them, and delete them at the end.
  const held = new Date('2999-01-01T00:00:00Z');
  deferNewJobs(held);

  for (const seed of [HARBOUR, LAKESIDE]) {
    const org = await seedOrg(seed, now);
    await seedRules(org, now);
    log(`${seed.name}: ${seed.users.length} users, ${seed.policies.length} policies, ${seed.keys.length} API keys`);
    for (const [i, spec] of seed.claims.entries()) await seedClaim(org, spec, i + 1);
    const states = await getDb()
      .selectFrom('claims')
      .select(['state', (eb) => eb.fn.countAll<number>().as('n')])
      .where('org_id', '=', org.id)
      .groupBy('state')
      .execute();
    log(`${seed.name}: ${seed.claims.length} claims (${states.map((s) => `${s.state as ClaimState} ${s.n}`).join(', ')})`);
    // The webhook is added last, so it receives events from now on rather than replaying the demo history.
    await createWebhook(userCtx(org.users.admin, new Date()), {
      url: 'http://webhook-sink:8090/hooks',
      events: ['claim.status_changed', 'claim.approved', 'claim.payment_recorded'],
    });
  }

  // Form reading already ran above, so nothing held is still needed.
  await getDb().deleteFrom('jobs').where('run_at', '>=', held).execute();
  deferNewJobs(null);

  log('');
  log('Sign in at http://localhost:8080 with any of these (password for all: Password123!):');
  for (const seed of [HARBOUR, LAKESIDE]) for (const u of seed.users) log(`  ${seed.name.padEnd(19)} ${u.role.padEnd(9)} ${u.key}@${seed.domain}`);
  log('');
  log('Demo API keys:');
  log(`  Harbour Mutual      read_write  ${DEMO_KEYS.harbourReadWrite}`);
  log(`  Harbour Mutual      read        ${DEMO_KEYS.harbourRead}`);
  log(`  Lakeside Insurance  read_write  ${DEMO_KEYS.lakesideReadWrite}`);
  log(`  Lakeside Insurance  read        ${DEMO_KEYS.lakesideRead}`);
  log(`Done in ${((Date.now() - started) / 1000).toFixed(1)}s.`);
}

main()
  .then(async () => {
    await closeDb();
    closeMailer();
    await closeRedis();
    process.exit(0);
  })
  .catch((err) => {
    console.error('Seeding failed:', err);
    process.exit(1);
  });
