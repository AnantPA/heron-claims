const MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6,
  jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11,
  november: 11, dec: 12, december: 12,
};
const MONTH = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';

export interface ParsedDate {
  iso: string;
  /** How sure we are of the reading: 1 for unambiguous formats, lower for e.g. 05/06/2026. */
  certainty: number;
}

function build(y: number, m: number, d: number): string | null {
  if (y < 100) y += 2000;
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return dt.toISOString().slice(0, 10);
}

/** How the organisation writes numeric dates: 03/10/2026 is 3 October (dmy) or March 10 (mdy). */
export type DateOrder = 'dmy' | 'mdy';

/**
 * Finds the first date in text. Numeric dates are read in `order` (day first unless told otherwise),
 * falling back to the other order when only that one is a valid date, with lower certainty.
 */
export function parseDate(text: string, order: DateOrder = 'dmy'): ParsedDate | null {
  const t = text.toLowerCase();
  let m: RegExpExecArray | null;

  if ((m = /\b(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\b/.exec(t))) {
    const iso = build(+m[1], +m[2], +m[3]);
    if (iso) return { iso, certainty: 1 };
  }
  if ((m = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?(?:\\s+of)?[\\s\\-/.,]+${MONTH}\\.?[\\s\\-/.,]+(\\d{4}|\\d{2})\\b`).exec(t))) {
    const iso = build(+m[3], MONTHS[m[2]], +m[1]);
    if (iso) return { iso, certainty: m[3].length === 2 ? 0.85 : 1 };
  }
  if ((m = new RegExp(`\\b${MONTH}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b`).exec(t))) {
    const iso = build(+m[3], MONTHS[m[1]], +m[2]);
    if (iso) return { iso, certainty: 1 };
  }
  if ((m = /\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})\b/.exec(t))) {
    const a = +m[1];
    const b = +m[2];
    const y = +m[3];
    const shortYear = m[3].length === 2 ? 0.1 : 0;
    const usual = order === 'dmy' ? 0.9 : 0.7; // only the day-first reading is valid
    const unusual = order === 'dmy' ? 0.7 : 0.9; // only the month-first reading is valid
    if (a > 12 && b <= 12) {
      const iso = build(y, b, a);
      if (iso) return { iso, certainty: usual - shortYear };
    } else if (b > 12 && a <= 12) {
      const iso = build(y, a, b);
      if (iso) return { iso, certainty: unusual - shortYear };
    } else {
      // Both readings are valid: go with how the organisation writes dates.
      const iso = order === 'dmy' ? build(y, b, a) : build(y, a, b);
      if (iso) return { iso, certainty: (a === b ? 0.9 : 0.6) - shortYear };
    }
  }
  return null;
}
