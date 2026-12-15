// Money is handled as integer minor units (pence/cents) in code to avoid floating-point errors,
// and as DECIMAL(14,2) strings in the database and API.

const AMOUNT_RE = /^(\d{1,3}(,\d{3})+|\d+)(\.(\d{1,2}))?$/;

/** Parses "£18,450.00", "GBP 2,000", "1320", 99.99 … into minor units. Throws on anything else. */
export function toMinor(input: string | number): number {
  if (typeof input === 'number') {
    if (!Number.isFinite(input) || input < 0) throw new Error(`Not an amount: ${input}`);
    return Math.round(input * 100);
  }
  const cleaned = input
    .trim()
    .replace(/^(GBP|USD|EUR|£|\$|€)\s*/i, '')
    .replace(/\s*(GBP|USD|EUR)$/i, '')
    .trim();
  const m = AMOUNT_RE.exec(cleaned);
  if (!m) throw new Error(`Not an amount: ${input}`);
  const whole = Number(m[1].replace(/,/g, ''));
  const fraction = m[4] ? Number(m[4].padEnd(2, '0')) : 0;
  return whole * 100 + fraction;
}

export function fromMinor(minor: number): string {
  const sign = minor < 0 ? '-' : '';
  const abs = Math.abs(Math.round(minor));
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

/** DECIMAL string from MySQL (or null) to minor units (or null). */
export function decimalToMinor(value: string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  return toMinor(value);
}
