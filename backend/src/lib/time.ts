import { DateTime } from 'luxon';

/** The calendar date (YYYY-MM-DD) of an instant in a timezone. */
export function localDate(instant: Date, timezone: string): string {
  return DateTime.fromJSDate(instant, { zone: timezone }).toISODate()!;
}

/**
 * Receipt facts for a claim received at `receivedAt`, for an organisation in `timezone` with an
 * acknowledgement period of `businessDays`:
 * - receivedDate: the actual day received, in the organisation's timezone;
 * - deadlineAt: 23:59 (end of that minute) local time on the Nth business day (Mon–Fri) after the
 *   received day, where a Saturday or Sunday receipt counts as received on the following Monday.
 */
export function computeReceipt(receivedAt: Date, timezone: string, businessDays: number): { receivedDate: string; deadlineAt: Date } {
  const local = DateTime.fromJSDate(receivedAt, { zone: timezone });
  let day = local.startOf('day');
  // Luxon weekday: 1 = Monday … 6 = Saturday, 7 = Sunday.
  if (day.weekday === 6) day = day.plus({ days: 2 });
  else if (day.weekday === 7) day = day.plus({ days: 1 });
  let counted = 0;
  while (counted < businessDays) {
    day = day.plus({ days: 1 });
    if (day.weekday <= 5) counted++;
  }
  const deadline = day.set({ hour: 23, minute: 59, second: 59, millisecond: 999 });
  return { receivedDate: local.toISODate()!, deadlineAt: deadline.toJSDate() };
}

/** Whole calendar days from `fromIso` to `toIso` (weekends included); negative if `to` is earlier. */
export function daysBetween(fromIso: string, toIso: string): number {
  const from = DateTime.fromISO(fromIso, { zone: 'UTC' });
  const to = DateTime.fromISO(toIso, { zone: 'UTC' });
  return Math.round(to.diff(from, 'days').days);
}

/** Start of a local calendar date in a timezone, as an instant. */
export function startOfLocalDay(isoDate: string, timezone: string): Date {
  return DateTime.fromISO(isoDate, { zone: timezone }).startOf('day').toJSDate();
}
