import type { RowDataPacket } from 'mysql2';
import { closeDb, getPool } from '../db/db.js';
import type { ClaimState, CoverType, LossType } from '../db/types.js';
import { encryptDob } from '../lib/crypto.js';
import { closeRedis } from '../lib/redis.js';
import { ensureBucket, putObject } from '../lib/s3.js';
import { computeReceipt, localDate } from '../lib/time.js';
import { makeClaimPdf } from './pdfFixtures.js';

/**
 * Adds 200,000 claims (with policies, approvals, payments, Q&A and audit entries) to the first
 * seeded organisation, using multi-row inserts. Run the seed first. Every claim points at one
 * shared PDF in storage, so the load is bound by the database, not by file uploads.
 */

const TOTAL = Number(process.env.LOAD_CLAIMS ?? 200_000);
const BATCH = 2_000;
const POLICIES = 20_000;
const YEARS_BACK = 3;
const DAY = 86_400_000;
const HOUR = 3_600_000;

// Deterministic pseudo-random numbers, so two loads produce the same data.
let seed = 0x9e3779b9;
function rand(): number {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)];
const between = (a: number, b: number) => a + rand() * (b - a);
function weighted<T>(options: Array<[T, number]>): T {
  let r = rand() * options.reduce((s, [, w]) => s + w, 0);
  for (const [v, w] of options) if ((r -= w) <= 0) return v;
  return options[options.length - 1][0];
}

const FIRST = ['Oliver', 'Amelia', 'George', 'Isla', 'Harry', 'Ava', 'Noah', 'Mia', 'Jack', 'Sophia', 'Leo', 'Grace', 'Arthur', 'Lily', 'Muhammad', 'Freya', 'Oscar', 'Emily', 'Charlie', 'Ivy', 'Thomas', 'Zara', 'Henry', 'Ruby', 'Ravi', 'Chen', 'Siobhan', 'Kwame', 'Ana', 'Tomasz'];
const LAST = ['Smith', 'Jones', 'Taylor', 'Brown', 'Williams', 'Wilson', 'Johnson', 'Davies', 'Robinson', 'Wright', 'Thompson', 'Evans', 'Walker', 'White', 'Roberts', 'Green', 'Hall', 'Wood', 'Jackson', 'Clarke', 'Khan', 'Murphy', 'Kowalski', 'Okafor', 'Singh', 'Byrne', 'Novak', 'Hughes', 'Edwards', 'Lewis'];
const DESCRIPTIONS: Record<LossType, string[]> = {
  'Water damage': ['A pipe burst under the kitchen sink and flooded the floor.', 'Water leaked from the bathroom above and damaged the ceiling.', 'The washing machine hose split and soaked the utility room.'],
  Fire: ['A pan fire in the kitchen damaged cupboards and the extractor.', 'An electrical fault started a fire in the living room.', 'A candle set light to the curtains.'],
  Theft: ['The house was broken into and electronics were stolen.', 'A bicycle was stolen from the locked shed.', 'Jewellery was taken during a burglary.'],
  Storm: ['High winds lifted roof tiles and rain came into the loft.', 'A fallen tree damaged the garden wall and fence.', 'Storm damage to the conservatory roof.'],
  'Accidental damage': ['The television was knocked over and the screen cracked.', 'A drink was spilled on the laptop.', 'A ladder fell through the glass door.'],
  Other: ['Damage found after returning from holiday; cause unclear.', 'Subsidence cracks appeared in the outside wall.'],
};
const LOSS_WEIGHTS: Array<[LossType, number]> = [
  ['Water damage', 34], ['Theft', 18], ['Storm', 16], ['Accidental damage', 18], ['Fire', 8], ['Other', 6],
];

function stateFor(ageDays: number): ClaimState {
  if (ageDays < 8) return weighted<ClaimState>([['reported', 50], ['in_assessment', 32], ['information_requested', 8], ['approved', 7], ['denied', 3]]);
  if (ageDays < 15) return weighted<ClaimState>([['reported', 2], ['in_assessment', 45], ['information_requested', 10], ['approved', 25], ['partly_paid', 8], ['denied', 10]]);
  if (ageDays < 60) return weighted<ClaimState>([['in_assessment', 18], ['information_requested', 6], ['approved', 18], ['partly_paid', 12], ['settled', 38], ['denied', 8]]);
  return weighted<ClaimState>([['in_assessment', 2], ['information_requested', 1], ['approved', 3], ['partly_paid', 5], ['settled', 80], ['denied', 9]]);
}

const money = (n: number) => n.toFixed(2);

async function insert(table: string, columns: string[], rows: unknown[][]) {
  if (!rows.length) return;
  await getPool().promise().query(`INSERT INTO ${table} (${columns.join(', ')}) VALUES ?`, [rows]);
}

async function main() {
  const started = Date.now();
  const pool = getPool().promise();
  const [orgs] = await pool.query<RowDataPacket[]>('SELECT * FROM organisations ORDER BY id LIMIT 1');
  const org = orgs[0];
  if (!org) throw new Error('No organisation found. Run the seed first: docker compose run --rm tools npm run seed');
  const tz: string = org.timezone;
  const [users] = await pool.query<RowDataPacket[]>('SELECT id, name, role FROM users WHERE org_id = ? AND active = 1', [org.id]);
  const handlers = users.filter((u) => u.role === 'handler');
  const nameOf = new Map(users.map((u) => [u.id as number, u.name as string]));
  const adjusters = users.filter((u) => u.role === 'adjuster');
  const admins = users.filter((u) => u.role === 'admin');
  if (!handlers.length || !adjusters.length || !admins.length) throw new Error('The organisation needs a Handler, an Adjuster and an Admin. Run the seed first.');
  const [rules] = await pool.query<RowDataPacket[]>("SELECT id, name FROM approval_rules WHERE org_id = ? AND name = 'Large claims'", [org.id]);
  const largeRule = rules[0] as { id: number; name: string } | undefined;

  console.log(`Loading ${TOTAL.toLocaleString('en-GB')} claims into ${org.name}…`);

  // One stored form shared by every loaded claim.
  await ensureBucket();
  const pdf = await makeClaimPdf(['Claim form (bulk-loaded demo data)', 'The original form for this claim is not part of the demo data set.']);
  const documentKey = `orgs/${org.id}/claims/bulk-load-form.pdf`;
  await putObject(documentKey, pdf, 'application/pdf');

  // Policies.
  const covers: CoverType[] = ['Home', 'Home', 'Contents', 'Contents', 'Landlord'];
  const [maxPol] = await pool.query<RowDataPacket[]>('SELECT COUNT(*) AS n FROM policies WHERE org_id = ?', [org.id]);
  const polOffset = Number(maxPol[0].n);
  const policies: Array<{ id: number; number: string; holder: string; cover: CoverType; excess: number }> = [];
  for (let start = 0; start < POLICIES; start += BATCH) {
    const rows: unknown[][] = [];
    for (let i = start; i < Math.min(POLICIES, start + BATCH); i++) {
      const cover = pick(covers);
      const holder = cover === 'Landlord' ? `${pick(LAST)} Lettings Ltd` : `${pick(FIRST)} ${pick(LAST)}`;
      const number = `HM-${String(3_000_000 + polOffset + i)}`;
      const excess = pick([100, 150, 250, 250, 350, 500, 1000]);
      const dob = cover === 'Landlord' ? null : encryptDob(`${1945 + Math.floor(rand() * 60)}-${String(1 + Math.floor(rand() * 12)).padStart(2, '0')}-${String(1 + Math.floor(rand() * 28)).padStart(2, '0')}`);
      rows.push([org.id, number, holder, dob, cover, money(excess)]);
      policies.push({ id: 0, number, holder, cover, excess });
    }
    await insert('policies', ['org_id', 'policy_number', 'policyholder_name', 'dob_encrypted', 'cover_type', 'excess'], rows);
  }
  const [polRows] = await pool.query<RowDataPacket[]>('SELECT id, policy_number FROM policies WHERE org_id = ? AND policy_number LIKE ?', [org.id, 'HM-3%']);
  const polIds = new Map(polRows.map((r) => [r.policy_number as string, r.id as number]));
  for (const p of policies) p.id = polIds.get(p.number)!;
  console.log(`  ${POLICIES.toLocaleString('en-GB')} policies (${((Date.now() - started) / 1000).toFixed(1)}s)`);

  // Claims: received times spread over the last three years, numbered in order of receipt.
  const now = Date.now();
  const times = Array.from({ length: TOTAL }, () => now - Math.pow(rand(), 1.3) * YEARS_BACK * 365 * DAY).sort((a, b) => a - b);
  const [numRow] = await pool.query<RowDataPacket[]>('SELECT next_claim_number AS n FROM organisations WHERE id = ? FOR UPDATE', [org.id]);
  let nextNumber = Number(numRow[0].n);
  await pool.query('UPDATE organisations SET next_claim_number = ? WHERE id = ?', [nextNumber + TOTAL, org.id]);

  const claimCols = [
    'org_id', 'number', 'reference', 'state', 'version', 'received_at', 'received_date', 'ack_deadline_at', 'document_key', 'document_name', 'document_size',
    'processing_status', 'extraction', 'suggested_policy_id', 'policy_number_text', 'policyholder_name', 'incident_date', 'amount_claimed', 'loss_type', 'description',
    'policy_id', 'created_by_user_id', 'acknowledged_by_user_id', 'acknowledged_at', 'overdue_notified_at', 'approval_rule_id', 'approval_rule_name',
    'approvals_required', 'approver_group', 'priority', 'settlement_amount', 'settlement_revision', 'amount_payable', 'amount_paid', 'denial_reason', 'denied_at',
    'denied_by_user_id', 'approved_at', 'settled_at', 'created_at', 'updated_at',
  ];
  const counts: Partial<Record<ClaimState, number>> = {};
  let overdue = 0;
  let paymentsTotal = 0;
  const clamp = (t: number) => Math.min(t, now - 60_000);

  for (let start = 0; start < TOTAL; start += BATCH) {
    const end = Math.min(TOTAL, start + BATCH);
    const claimRows: unknown[][] = [];
    type Follow = { number: number; state: ClaimState; payable: number; settlement: number; approvedAt: number | null; ackAt: number | null; settledAt: number | null; paidParts: Array<{ amount: number; at: number }>; approvers: number[]; asker: number | null; deniedAt: number | null; createdAt: number; handler: number; ref: string };
    const follow: Follow[] = [];

    for (let i = start; i < end; i++) {
      const receivedAt = times[i];
      const number = nextNumber++;
      const reference = `CLM-${String(number).padStart(6, '0')}`;
      const { receivedDate, deadlineAt } = computeReceipt(new Date(receivedAt), tz, org.ack_business_days);
      const ageDays = (now - receivedAt) / DAY;
      const state = stateFor(ageDays);
      counts[state] = (counts[state] ?? 0) + 1;
      const policy = pick(policies);
      const lossType = weighted(LOSS_WEIGHTS);
      const amount = Math.round(Math.exp(between(Math.log(150), Math.log(25_000))) * 100) / 100;
      const incidentDate = localDate(new Date(receivedAt - Math.floor(between(0, 30)) * DAY), tz);
      const description = pick(DESCRIPTIONS[lossType]);
      const handler = pick(handlers).id as number;
      const extraction = JSON.stringify({
        policyNumber: { value: policy.number, confidence: 0.95 },
        policyholderName: { value: policy.holder, confidence: 0.9 },
        incidentDate: { value: incidentDate, confidence: 0.9 },
        amountClaimed: { value: money(amount), confidence: 0.92 },
        lossType: { value: lossType, confidence: 0.8 },
        description: { value: description, confidence: 0.85 },
      });

      const reported = state === 'reported';
      const late = rand() < 0.1;
      const ackAt = reported ? null : clamp(late ? deadlineAt.getTime() + between(1, 72) * HOUR : receivedAt + between(1, Math.max(2, (deadlineAt.getTime() - receivedAt) / HOUR - 1)) * HOUR);
      const isOverdue = reported && deadlineAt.getTime() < now;
      if (isOverdue) overdue++;
      const large = amount > 10_000 && largeRule;
      const n = large ? 2 : 1;
      const decided = state !== 'reported' && state !== 'in_assessment' && state !== 'information_requested' && state !== 'denied';
      const settlement = decided ? Math.round(amount * between(0.7, 1)) : 0;
      const payable = decided ? Math.max(0, settlement - policy.excess) : 0;
      const approvedAt = decided ? clamp(ackAt! + between(1, 10) * DAY) : null;
      const paidParts: Follow['paidParts'] = [];
      let settledAt: number | null = null;
      if (state === 'settled') {
        const at = clamp(approvedAt! + between(1, 14) * DAY);
        if (payable > 0) paidParts.push({ amount: payable, at });
        settledAt = at;
      } else if (state === 'partly_paid') {
        paidParts.push({ amount: Math.round(payable * between(0.3, 0.7) * 100) / 100 || 0.01, at: clamp(approvedAt! + between(1, 7) * DAY) });
      }
      const paid = paidParts.reduce((s, p) => s + p.amount, 0);
      const deniedAt = state === 'denied' ? clamp(ackAt! + between(1, 7) * DAY) : null;
      const approvers = decided ? [...new Set(Array.from({ length: n }, () => pick(adjusters).id as number))] : [];
      while (approvers.length < n) approvers.push(adjusters.find((a) => !approvers.includes(a.id))?.id ?? approvers[0]);
      const lastChange = Math.max(receivedAt, ackAt ?? 0, approvedAt ?? 0, settledAt ?? 0, deniedAt ?? 0, ...paidParts.map((p) => p.at));

      claimRows.push([
        org.id, number, reference, state, 1 + (ackAt ? 1 : 0) + (decided ? 2 : 0) + paidParts.length, new Date(receivedAt), receivedDate, deadlineAt,
        documentKey, 'claim-form.pdf', pdf.length, 'completed', extraction, policy.id, policy.number, policy.holder, incidentDate, money(amount), lossType, description,
        policy.id, handler, ackAt ? handler : null, ackAt ? new Date(ackAt) : null, isOverdue ? new Date(Math.min(now, deadlineAt.getTime() + HOUR)) : null,
        reported ? null : large ? largeRule.id : null, reported ? null : large ? largeRule.name : 'Default rule', reported ? null : n,
        reported ? null : 'adjusters', reported ? null : large ? 'Urgent' : 'Normal', decided ? money(settlement) : null, decided ? 1 : 0, decided ? money(payable) : null,
        money(paid), state === 'denied' ? 'The loss is not covered under the policy terms.' : null, deniedAt ? new Date(deniedAt) : null,
        deniedAt ? pick(adjusters).id : null, approvedAt ? new Date(approvedAt) : null, settledAt ? new Date(settledAt) : null, new Date(receivedAt), new Date(lastChange),
      ]);
      follow.push({
        number, state, payable, settlement, approvedAt, ackAt, settledAt, paidParts, approvers, deniedAt, createdAt: receivedAt, handler, ref: reference,
        asker: state === 'information_requested' ? (pick(adjusters).id as number) : null,
      });
    }
    await insert('claims', claimCols, claimRows);

    // Look the new ids up by claim number (unique per organisation).
    const [idRows] = await pool.query<RowDataPacket[]>('SELECT id, number FROM claims WHERE org_id = ? AND number BETWEEN ? AND ?', [org.id, follow[0].number, follow[follow.length - 1].number]);
    const ids = new Map(idRows.map((r) => [r.number as number, r.id as number]));

    const decisions: unknown[][] = [];
    const payments: unknown[][] = [];
    const messages: unknown[][] = [];
    const audit: unknown[][] = [];
    for (const f of follow) {
      const id = ids.get(f.number)!;
      audit.push([org.id, 'claim', id, id, 'claim.created', 'system', null, null, 'Data load', JSON.stringify({ source: 'bulk_load' }), new Date(f.createdAt)]);
      if (f.ackAt) audit.push([org.id, 'claim', id, id, 'claim.acknowledged', 'user', f.handler, null, nameOf.get(f.handler), JSON.stringify({ onTime: true }), new Date(f.ackAt)]);
      for (const [k, userId] of f.approvers.entries()) {
        decisions.push([id, userId, 'approve', money(f.settlement), 1, null, new Date(Math.max(f.ackAt!, f.approvedAt! - (f.approvers.length - k) * HOUR))]);
      }
      if (f.deniedAt) decisions.push([id, pick(adjusters).id, 'deny', null, null, 'The loss is not covered under the policy terms.', new Date(f.deniedAt)]);
      if (f.asker) {
        const at = new Date(clamp(f.ackAt! + DAY));
        decisions.push([id, f.asker, 'request_info', null, null, 'Please send photos of the damage and the repair estimate.', at]);
        messages.push([id, 'question', f.asker, 'Please send photos of the damage and the repair estimate.', at]);
      }
      for (const [k, p] of f.paidParts.entries()) {
        payments.push([org.id, id, money(p.amount), localDate(new Date(p.at), tz), `BULK-${f.ref}-${k + 1}`, pick(admins).id, new Date(p.at)]);
        paymentsTotal++;
      }
    }
    await insert('claim_decisions', ['claim_id', 'user_id', 'kind', 'settlement_amount', 'settlement_revision', 'comment', 'created_at'], decisions);
    await insert('payments', ['org_id', 'claim_id', 'amount', 'payment_date', 'reference', 'created_by_user_id', 'created_at'], payments);
    await insert('claim_messages', ['claim_id', 'kind', 'user_id', 'body', 'created_at'], messages);
    await insert('audit_events', ['org_id', 'entity_type', 'entity_id', 'claim_id', 'action', 'actor_type', 'actor_user_id', 'actor_api_key_id', 'actor_label', 'details', 'created_at'], audit);

    if (end % 20_000 === 0 || end === TOTAL) {
      console.log(`  ${end.toLocaleString('en-GB')} claims (${((Date.now() - started) / 1000).toFixed(1)}s)`);
    }
  }

  console.log('');
  console.log(`States: ${Object.entries(counts).map(([s, n]) => `${s} ${n.toLocaleString('en-GB')}`).join(', ')}`);
  console.log(`Payments: ${paymentsTotal.toLocaleString('en-GB')}. Overdue (already marked as notified, so no email flood): ${overdue.toLocaleString('en-GB')}.`);
  console.log(`Loaded in ${((Date.now() - started) / 1000).toFixed(1)}s.`);
}

main()
  .then(async () => {
    await closeDb();
    await closeRedis();
    process.exit(0);
  })
  .catch((err) => {
    console.error('Large load failed:', err);
    process.exit(1);
  });
