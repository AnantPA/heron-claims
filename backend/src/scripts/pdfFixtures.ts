import { PDFDocument, rgb, StandardFonts } from 'pdf-lib';

/**
 * Builds a text-based claim form PDF (Helvetica, one line per entry) — used by tests, the seed
 * and the large-data loader. Long lines are wrapped to the page width.
 */
export async function makeClaimPdf(lines: string[], opts: { fontSize?: number; title?: string } = {}): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.setTitle(opts.title ?? 'Claim form');
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const size = opts.fontSize ?? 11;
  const lineHeight = size * 1.4;
  const maxWidth = 612 - 120;
  let page = doc.addPage([612, 792]);
  let y = 740;
  for (const raw of lines) {
    for (const line of wrap(raw, (t) => font.widthOfTextAtSize(t, size), maxWidth)) {
      if (y < 60) {
        page = doc.addPage([612, 792]);
        y = 740;
      }
      if (line) page.drawText(line, { x: 60, y, size, font, color: rgb(0, 0, 0) });
      y -= lineHeight;
    }
  }
  return Buffer.from(await doc.save());
}

function wrap(text: string, width: (t: string) => number, max: number): string[] {
  if (!text || width(text) <= max) return [text];
  const out: string[] = [];
  let current = '';
  for (const word of text.split(' ')) {
    const next = current ? `${current} ${word}` : word;
    if (width(next) > max && current) {
      out.push(current);
      current = word;
    } else {
      current = next;
    }
  }
  if (current) out.push(current);
  return out;
}

/** A PDF with shapes but no text layer (stands in for a scanned form). */
export async function makeImageOnlyPdf(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  page.drawRectangle({ x: 60, y: 600, width: 400, height: 120, color: rgb(0.8, 0.8, 0.8) });
  return Buffer.from(await doc.save());
}
