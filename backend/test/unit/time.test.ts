import { describe, expect, test } from 'vitest';
import { computeReceipt, daysBetween, localDate } from '../../src/lib/time.js';

const LONDON = 'Europe/London';

describe('computeReceipt (acknowledgement deadline)', () => {
  test('Monday receipt with 5 business days is due 23:59 the following Monday', () => {
    const r = computeReceipt(new Date('2026-12-07T10:00:00Z'), LONDON, 5); // Mon 7 Dec
    expect(r.receivedDate).toBe('2026-12-07');
    expect(r.deadlineAt.toISOString()).toBe('2026-12-14T23:59:59.999Z'); // GMT in December
  });

  test('saturday receipt counts from monday', () => {
    const r = computeReceipt(new Date('2026-12-12T09:00:00Z'), LONDON, 5); // Sat 12 Dec → Mon 14 Dec
    expect(r.receivedDate).toBe('2026-12-12');
    expect(r.deadlineAt.toISOString()).toBe('2026-12-21T23:59:59.999Z'); // Mon 14 + 5 business days = Mon 21
  });

  test('sunday receipt with 1 business day is due Tuesday', () => {
    const r = computeReceipt(new Date('2026-12-13T23:30:00Z'), LONDON, 1); // Sun 13 Dec 23:30 London
    expect(r.receivedDate).toBe('2026-12-13');
    expect(r.deadlineAt.toISOString()).toBe('2026-12-15T23:59:59.999Z');
  });

  test('the received day is judged in the organisation timezone, not UTC', () => {
    // 23:30 UTC Monday is already Tuesday 05:00 in Kolkata.
    const r = computeReceipt(new Date('2026-12-14T23:30:00Z'), 'Asia/Kolkata', 1);
    expect(r.receivedDate).toBe('2026-12-15');
    // Wed 16 Dec 23:59:59.999 IST = 18:29:59.999Z
    expect(r.deadlineAt.toISOString()).toBe('2026-12-16T18:29:59.999Z');
  });

  test('friday late-evening receipt in New York (already Saturday UTC) skips the weekend correctly', () => {
    // Fri 11 Dec 22:00 EST = Sat 03:00Z. Received Friday locally → 1 business day → Monday.
    const r = computeReceipt(new Date('2026-12-12T03:00:00Z'), 'America/New_York', 1);
    expect(r.receivedDate).toBe('2026-12-11');
    expect(r.deadlineAt.toISOString()).toBe('2026-12-15T04:59:59.999Z'); // Mon 14 Dec 23:59:59.999 EST
  });

  test('dst week: deadline uses the local offset on the deadline day', () => {
    // Fri 27 Mar 2026 (GMT); clocks go forward Sun 29 Mar; Monday 30 Mar is BST (UTC+1).
    const r = computeReceipt(new Date('2026-03-27T12:00:00Z'), LONDON, 1);
    expect(r.deadlineAt.toISOString()).toBe('2026-03-30T22:59:59.999Z');
  });

  test('a 10 business day period spans two weekends', () => {
    const r = computeReceipt(new Date('2026-12-02T12:00:00Z'), LONDON, 10); // Wed 2 Dec
    expect(r.deadlineAt.toISOString()).toBe('2026-12-16T23:59:59.999Z'); // Wed 16 Dec
  });
});

describe('date helpers', () => {
  test('daysBetween counts calendar days including weekends', () => {
    expect(daysBetween('2026-10-03', '2026-10-10')).toBe(7);
    expect(daysBetween('2026-12-14', '2026-12-14')).toBe(0);
    expect(daysBetween('2026-12-15', '2026-12-14')).toBe(-1);
    expect(daysBetween('2026-03-28', '2026-03-30')).toBe(2); // across a DST change
  });

  test('localDate gives the calendar date in a timezone', () => {
    expect(localDate(new Date('2026-12-14T23:30:00Z'), 'Asia/Kolkata')).toBe('2026-12-15');
    expect(localDate(new Date('2026-12-14T23:30:00Z'), 'America/New_York')).toBe('2026-12-14');
  });
});
