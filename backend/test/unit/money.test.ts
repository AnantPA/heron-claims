import { describe, expect, test } from 'vitest';
import { fromMinor, toMinor } from '../../src/lib/money.js';

describe('money', () => {
  test('parses amounts with symbols, codes and thousands separators into minor units', () => {
    expect(toMinor('£18,450.00')).toBe(1845000);
    expect(toMinor('1,320.00')).toBe(132000);
    expect(toMinor('785.4')).toBe(78540);
    expect(toMinor('GBP 2,000')).toBe(200000);
    expect(toMinor('$ 12.5')).toBe(1250);
    expect(toMinor(99.99)).toBe(9999);
    expect(toMinor('0.10')).toBe(10);
  });

  test('rejects text that is not an amount', () => {
    expect(() => toMinor('abc')).toThrow();
    expect(() => toMinor('1.234')).toThrow();
    expect(() => toMinor('')).toThrow();
  });

  test('formats minor units as a two-decimal string', () => {
    expect(fromMinor(78540)).toBe('785.40');
    expect(fromMinor(5)).toBe('0.05');
    expect(fromMinor(0)).toBe('0.00');
    expect(fromMinor(123456789)).toBe('1234567.89');
  });
});
