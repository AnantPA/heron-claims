import { sql } from 'kysely';
import { DateTime } from 'luxon';
import { getDb } from '../db/db.js';
import { CLAIM_STATES, LOSS_TYPES, type ClaimState, type LossType } from '../db/types.js';
import { fromMinor, toMinor } from '../lib/money.js';
import type { Ctx } from './context.js';

export interface ReportRange {
  /** Inclusive local dates (YYYY-MM-DD) in the organisation's timezone. */
  from?: string;
  to?: string;
}

const MAX_MONTHS = 120;

/** Months 'YYYY-MM' from `first` to `last` inclusive. */
function monthsBetween(first: string, last: string): string[] {
  const out: string[] = [];
  let m = DateTime.fromISO(`${first}-01`, { zone: 'UTC' });
  const end = DateTime.fromISO(`${last}-01`, { zone: 'UTC' });
  while (m <= end && out.length < MAX_MONTHS) {
    out.push(m.toFormat('yyyy-MM'));
    m = m.plus({ months: 1 });
  }
  return out;
}

/**
 * The four Admin reports. The range filters the received date for the claim reports
 * (states, types of loss, on-time acknowledgement), the months shown for the payments report, and
 * the settled date for the average time to settle.
 */
export async function getReports(ctx: Ctx, range: ReportRange) {
  const db = getDb();
  const org = await db.selectFrom('organisations').select(['timezone', 'currency']).where('id', '=', ctx.orgId).executeTakeFirstOrThrow();
  const tz = org.timezone;

  const received = () => {
    let q = db.selectFrom('claims as c').where('c.org_id', '=', ctx.orgId);
    if (range.from) q = q.where('c.received_date', '>=', range.from);
    if (range.to) q = q.where('c.received_date', '<=', range.to);
    return q;
  };

  // 1. Claims by state and by type of loss.
  const [stateRows, lossRows] = await Promise.all([
    received().select(['c.state', (eb) => eb.fn.countAll<number>().as('n')]).groupBy('c.state').execute(),
    received().select(['c.loss_type', (eb) => eb.fn.countAll<number>().as('n')]).groupBy('c.loss_type').execute(),
  ]);
  const byState = CLAIM_STATES.map((state) => ({ state, count: Number(stateRows.find((r) => r.state === state)?.n ?? 0) }));
  const byLossType: Array<{ lossType: LossType | null; count: number }> = [...LOSS_TYPES, null]
    .map((lossType) => ({ lossType, count: Number(lossRows.find((r) => r.loss_type === lossType)?.n ?? 0) }))
    .filter((r) => r.lossType !== null || r.count > 0);

  // 2. Share acknowledged on time, per month of receipt. On time: acknowledged by the deadline.
  // Late: acknowledged after it, or still unacknowledged with the deadline passed. Not yet due: left out of the share.
  const ackRows = await received()
    .select([
      sql<string>`DATE_FORMAT(c.received_date, '%Y-%m')`.as('month'),
      sql<number>`SUM(c.acknowledged_at IS NOT NULL AND c.acknowledged_at <= c.ack_deadline_at)`.as('on_time'),
      sql<number>`SUM((c.acknowledged_at IS NOT NULL AND c.acknowledged_at > c.ack_deadline_at) OR (c.acknowledged_at IS NULL AND c.ack_deadline_at < ${ctx.now}))`.as(
        'late',
      ),
      sql<number>`SUM(c.acknowledged_at IS NULL AND c.ack_deadline_at >= ${ctx.now})`.as('not_due'),
    ])
    .groupBy(sql`DATE_FORMAT(c.received_date, '%Y-%m')`)
    .orderBy('month')
    .execute();
  const ackOnTimeByMonth = ackRows.map((r) => {
    const onTime = Number(r.on_time);
    const late = Number(r.late);
    return { month: r.month, onTime, late, notYetDue: Number(r.not_due), share: onTime + late ? onTime / (onTime + late) : null };
  });

  // 3. Per month: paid (by payment date) and still payable on approved claims at the month's end.
  const paymentsByMonth = await paymentsReport(ctx, tz, range);

  // 4. Average days from received to settled, for claims settled in the range.
  let settled = db
    .selectFrom('claims')
    .select([
      sql<number | null>`AVG(TIMESTAMPDIFF(SECOND, received_at, settled_at)) / 86400`.as('days'),
      (eb) => eb.fn.countAll<number>().as('n'),
    ])
    .where('org_id', '=', ctx.orgId)
    .where('state', '=', 'settled')
    .where('settled_at', 'is not', null);
  if (range.from) settled = settled.where('settled_at', '>=', DateTime.fromISO(range.from, { zone: tz }).startOf('day').toJSDate());
  if (range.to) settled = settled.where('settled_at', '<', DateTime.fromISO(range.to, { zone: tz }).plus({ days: 1 }).startOf('day').toJSDate());
  const avg = await settled.executeTakeFirstOrThrow();
  const n = Number(avg.n);

  return {
    range: { from: range.from ?? null, to: range.to ?? null },
    currency: org.currency,
    byState: byState as Array<{ state: ClaimState; count: number }>,
    byLossType,
    ackOnTimeByMonth,
    paymentsByMonth,
    avgDaysToSettle: { days: n ? Math.round(Number(avg.days) * 10) / 10 : null, claims: n },
  };
}

async function paymentsReport(ctx: Ctx, tz: string, range: ReportRange) {
  const db = getDb();
  const nowMonth = DateTime.fromJSDate(ctx.now, { zone: tz }).toFormat('yyyy-MM');
  let first = range.from?.slice(0, 7);
  if (!first) {
    const earliest = await db
      .selectFrom('claims')
      .select((eb) => eb.fn.min('approved_at').as('at'))
      .where('org_id', '=', ctx.orgId)
      .where('approved_at', 'is not', null)
      .executeTakeFirst();
    const firstPayment = await db.selectFrom('payments').select((eb) => eb.fn.min('payment_date').as('d')).where('org_id', '=', ctx.orgId).executeTakeFirst();
    const candidates = [
      earliest?.at ? DateTime.fromJSDate(new Date(earliest.at as unknown as string), { zone: tz }).toFormat('yyyy-MM') : null,
      firstPayment?.d ? String(firstPayment.d).slice(0, 7) : null,
    ].filter((x): x is string => x !== null);
    if (!candidates.length) return [];
    first = candidates.sort()[0];
  }
  const last = range.to?.slice(0, 7) ?? nowMonth;
  const months = monthsBetween(first, last);
  if (!months.length) return [];

  // Month boundaries as instants in the organisation's timezone (approvals are timestamps).
  const starts = months.map((m) => DateTime.fromISO(`${m}-01`, { zone: tz }).startOf('day').toJSDate());
  const endOfLast = DateTime.fromISO(`${months.at(-1)}-01`, { zone: tz }).plus({ months: 1 }).startOf('day').toJSDate();
  const bucket = sql<string>`CASE ${sql.join(
    starts.map((start, i) => sql`WHEN approved_at < ${i + 1 < starts.length ? starts[i + 1] : endOfLast} AND approved_at >= ${start} THEN ${months[i]}`),
    sql` `,
  )} ELSE 'before' END`;
  const approvals = await db
    .selectFrom('claims')
    .select([bucket.as('month'), (eb) => eb.fn.countAll<number>().as('n'), sql<string>`COALESCE(SUM(amount_payable), 0)`.as('payable')])
    .where('org_id', '=', ctx.orgId)
    .where('approved_at', 'is not', null)
    .where('approved_at', '<', endOfLast)
    .groupBy('month')
    .execute();
  const payments = await db
    .selectFrom('payments')
    .select([
      sql<string>`IF(payment_date < ${`${months[0]}-01`}, 'before', DATE_FORMAT(payment_date, '%Y-%m'))`.as('month'),
      sql<string>`SUM(amount)`.as('paid'),
    ])
    .where('org_id', '=', ctx.orgId)
    .where('payment_date', '<', DateTime.fromISO(`${months.at(-1)}-01`).plus({ months: 1 }).toISODate()!)
    .groupBy('month')
    .execute();

  const minor = (v: string | null | undefined) => (v ? toMinor(String(v)) : 0);
  let payableToDate = minor(approvals.find((a) => a.month === 'before')?.payable);
  let paidToDate = minor(payments.find((p) => p.month === 'before')?.paid);
  return months.map((month) => {
    const a = approvals.find((x) => x.month === month);
    const p = payments.find((x) => x.month === month);
    payableToDate += minor(a?.payable);
    paidToDate += minor(p?.paid);
    return {
      month,
      approvedCount: Number(a?.n ?? 0),
      approvedPayable: fromMinor(minor(a?.payable)),
      paid: fromMinor(minor(p?.paid)),
      outstanding: fromMinor(Math.max(0, payableToDate - paidToDate)),
    };
  });
}
