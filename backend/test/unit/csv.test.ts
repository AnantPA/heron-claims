import { describe, expect, test } from 'vitest';
import { csvRow, escapeCsv } from '../../src/lib/csv.js';

describe('CSV cells', () => {
  test('plain values pass through; null is empty', () => {
    expect(escapeCsv('CLM-000001')).toBe('CLM-000001');
    expect(escapeCsv('1200.00')).toBe('1200.00');
    expect(escapeCsv(null)).toBe('');
    expect(escapeCsv(42)).toBe('42');
  });

  test('commas, quotes and line breaks are quoted (RFC 4180)', () => {
    expect(escapeCsv('Ellis, Margaret')).toBe('"Ellis, Margaret"');
    expect(escapeCsv('He said "hi"')).toBe('"He said ""hi"""');
    expect(escapeCsv('line 1\nline 2')).toBe('"line 1\nline 2"');
  });

  test('cells a spreadsheet would run as a formula are neutralised', () => {
    expect(escapeCsv('=SUM(A1)')).toBe("'=SUM(A1)");
    expect(escapeCsv('+44 20 7946 0000')).toBe("'+44 20 7946 0000");
    expect(escapeCsv('-2+3')).toBe("'-2+3");
    expect(escapeCsv('@cmd')).toBe("'@cmd");
    expect(escapeCsv('\t=1')).toBe("'\t=1");
    expect(escapeCsv('=HYPERLINK("http://x","y")')).toBe('"\'=HYPERLINK(""http://x"",""y"")"');
  });

  test('a row ends with CRLF', () => {
    expect(csvRow(['a', 'b,c', null])).toBe('a,"b,c",\r\n');
  });
});
