import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { getDocument, VerbosityLevel } from 'pdfjs-dist/legacy/build/pdf.mjs';

export class NoTextError extends Error {
  constructor() {
    super('The form has no readable text. Scanned documents and photos are not supported.');
    this.name = 'NoTextError';
  }
}

export class UnreadablePdfError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'UnreadablePdfError';
  }
}

const require = createRequire(import.meta.url);
const standardFontDataUrl = join(dirname(require.resolve('pdfjs-dist/package.json')), 'standard_fonts') + '/';
const MAX_PAGES = 10;

interface Item {
  str: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Extracts the text of a text-based PDF as lines in reading order: items are grouped by their
 * baseline (y), ordered left to right, and pages are separated by a blank line. A large vertical
 * gap between lines becomes a blank line too.
 */
export async function extractPdfLines(buf: Buffer): Promise<string[]> {
  let doc;
  try {
    doc = await getDocument({
      data: new Uint8Array(buf),
      standardFontDataUrl,
      disableFontFace: true,
      useSystemFonts: false,
      verbosity: VerbosityLevel.ERRORS,
    }).promise;
  } catch (err) {
    const name = (err as { name?: string })?.name;
    if (name === 'PasswordException') throw new UnreadablePdfError('The PDF is password protected.');
    throw new UnreadablePdfError(`The file could not be read as a PDF (${(err as Error).message}).`);
  }
  try {
    const lines: string[] = [];
    const pages = Math.min(doc.numPages, MAX_PAGES);
    for (let p = 1; p <= pages; p++) {
      const page = await doc.getPage(p);
      const content = await page.getTextContent();
      const items: Item[] = [];
      for (const raw of content.items) {
        if (!('str' in raw) || !raw.str.trim()) continue;
        items.push({ str: raw.str, x: raw.transform[4], y: raw.transform[5], width: raw.width, height: raw.height || 10 });
      }
      if (p > 1 && lines.length) lines.push('');
      lines.push(...groupLines(items));
      page.cleanup();
    }
    const text = lines.join('').replace(/\s/g, '');
    if (text.length < 10) throw new NoTextError();
    return lines;
  } finally {
    await doc.destroy();
  }
}

function groupLines(items: Item[]): string[] {
  items.sort((a, b) => b.y - a.y || a.x - b.x);
  const rows: { y: number; height: number; items: Item[] }[] = [];
  for (const it of items) {
    const row = rows.find((r) => Math.abs(r.y - it.y) <= Math.max(2, it.height * 0.3));
    if (row) row.items.push(it);
    else rows.push({ y: it.y, height: it.height, items: [it] });
  }
  rows.sort((a, b) => b.y - a.y);
  const out: string[] = [];
  let prev: { y: number; height: number } | undefined;
  for (const row of rows) {
    if (prev && prev.y - row.y > Math.max(prev.height, row.height) * 2.2) out.push('');
    row.items.sort((a, b) => a.x - b.x);
    let line = '';
    let end = -Infinity;
    for (const it of row.items) {
      // Separate items that are not touching (a gap wider than ~a space).
      if (line && it.x > end + it.height * 0.15) line += ' ';
      line += it.str;
      end = it.x + it.width;
    }
    out.push(line.replace(/\s+/g, ' ').trim());
    prev = row;
  }
  return out;
}
