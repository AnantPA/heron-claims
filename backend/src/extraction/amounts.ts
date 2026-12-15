import { toMinor } from '../lib/money.js';

export interface ParsedAmount {
  minor: number;
  hasCurrency: boolean;
}

// The number must not start straight after a digit, "." or ",", so a format this doesn't read
// ("1.320,50") gives no amount rather than its trailing digits.
const AMOUNT_RE = /(£|\$|€|\b(?:GBP|USD|EUR)\b)?\s?(?<![\d.,])(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?(?![\d.,]*\d)/i;

/** Finds the first money amount in text ("£18,450.00", "GBP 2,000", "1,320.00", "450"). */
export function parseAmount(text: string): ParsedAmount | null {
  const m = AMOUNT_RE.exec(text);
  if (!m) return null;
  try {
    const minor = toMinor(`${m[2]}${m[3] !== undefined ? `.${m[3]}` : ''}`);
    return { minor, hasCurrency: Boolean(m[1]) };
  } catch {
    return null;
  }
}
