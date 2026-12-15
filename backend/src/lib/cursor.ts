/**
 * Opaque cursor for keyset pagination over (updated_at, id): base64url of {"u": ISO time, "i": id}.
 * Pages never skip or repeat a row, even with many rows changed in the same millisecond.
 */
export interface Cursor {
  updatedAt: Date;
  id: number;
}

export function encodeCursor(c: Cursor): string {
  return Buffer.from(JSON.stringify({ u: c.updatedAt.toISOString(), i: c.id })).toString('base64url');
}

/** The cursor, or null when it isn't one of ours. */
export function decodeCursor(raw: string): Cursor | null {
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as { u?: unknown; i?: unknown };
    if (typeof parsed.u !== 'string' || typeof parsed.i !== 'number' || !Number.isInteger(parsed.i) || parsed.i < 0) return null;
    const updatedAt = new Date(parsed.u);
    if (Number.isNaN(updatedAt.getTime())) return null;
    return { updatedAt, id: parsed.i };
  } catch {
    return null;
  }
}
