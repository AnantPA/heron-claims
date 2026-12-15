import { describe, expect, test } from 'vitest';
import { extractPdfLines, NoTextError } from '../../src/extraction/pdfText.js';
import { parseClaimForm } from '../../src/extraction/parse.js';
import { makeClaimPdf, makeImageOnlyPdf } from '../../src/scripts/pdfFixtures.js';
import { samplePdf } from '../helpers.js';

async function read(buf: Buffer, today = '2026-12-14') {
  return parseClaimForm(await extractPdfLines(buf), { today });
}
async function readLines(lines: string[], today = '2026-12-14') {
  return read(await makeClaimPdf(lines), today);
}

describe('provided samples', () => {
  test('sample-1: standard layout with every field labelled', async () => {
    const r = await read(samplePdf('sample-1.pdf'));
    expect(r.policyNumber.value).toBe('HH-3318402');
    expect(r.policyNumber.confidence).toBeGreaterThanOrEqual(0.9);
    expect(r.policyholderName.value).toBe('Helen Marsh');
    expect(r.incidentDate.value).toBe('2026-11-22');
    expect(r.amountClaimed.value).toBe(214500);
    expect(r.lossType).toMatchObject({ value: 'Water damage' });
    expect(r.lossType.confidence).toBeGreaterThanOrEqual(0.9);
    expect(r.description.value).toMatch(/^The pipe under the bathroom sink cracked/);
  });

  test('sample-2: "Policy no." without colon, "Insured", "Date of loss" in words, no type of loss, amount without symbol', async () => {
    const r = await read(samplePdf('sample-2.pdf'));
    expect(r.policyNumber.value).toBe('CT-4471209');
    expect(r.policyholderName.value).toBe('Tom Whitaker');
    expect(r.incidentDate.value).toBe('2026-11-26');
    expect(r.amountClaimed.value).toBe(132000);
    expect(r.lossType.value).toBe('Theft');
    expect(r.lossType.confidence).toBeGreaterThanOrEqual(0.4);
    expect(r.lossType.confidence).toBeLessThanOrEqual(0.85);
    expect(r.description.value).toBe('My bicycle was taken from the locked shed overnight.');
  });

  test('sample-3: accidental damage with pence', async () => {
    const r = await read(samplePdf('sample-3.pdf'));
    expect(r.policyNumber.value).toBe('LL-5590034');
    expect(r.policyholderName.value).toBe('Priya Nair');
    expect(r.amountClaimed.value).toBe(78540);
    expect(r.lossType.value).toBe('Accidental damage');
    expect(r.description.value).toMatch(/cracked the ceramic hob/);
  });
});

describe('layout variations', () => {
  test('label on its own line with the value on the next line', async () => {
    const r = await readLines(['CLAIM FORM', 'Policy number:', 'HH-1234567', 'Policyholder:', 'Ann Lee', 'Date of incident:', '2026-10-03']);
    expect(r.policyNumber.value).toBe('HH-1234567');
    expect(r.policyholderName.value).toBe('Ann Lee');
    expect(r.incidentDate.value).toBe('2026-10-03');
  });

  test.each([
    ['Date of loss: 3 Oct 2026', '2026-10-03'],
    ['Date of loss: 3 October 2026', '2026-10-03'],
    ['Date of loss: Saturday 3rd October 2026', '2026-10-03'],
    ['Date of loss: October 3, 2026', '2026-10-03'],
    ['Date of loss: 03/10/2026', '2026-10-03'],
    ['Date of loss: 3-Oct-2026', '2026-10-03'],
    ['Date of loss: 03.10.2026', '2026-10-03'],
    ['Incident date - 25/11/2026', '2026-11-25'],
  ])('date written as %s', async (line, iso) => {
    const r = await readLines(['Policy number: HH-1234567', line]);
    expect(r.incidentDate.value).toBe(iso);
    expect(r.incidentDate.confidence).toBeGreaterThan(0.5);
  });

  test('ambiguous day/month dates get lower confidence than unambiguous ones', async () => {
    const ambiguous = await readLines(['Date of loss: 05/06/2026']);
    const clear = await readLines(['Date of loss: 5 June 2026']);
    expect(ambiguous.incidentDate.value).toBe('2026-06-05');
    expect(ambiguous.incidentDate.confidence).toBeLessThan(clear.incidentDate.confidence);
  });

  test('a date in the future is suspicious', async () => {
    const r = await readLines(['Date of incident: 2027-01-05'], '2026-12-14');
    expect(r.incidentDate.value).toBe('2027-01-05');
    expect(r.incidentDate.confidence).toBeLessThan(0.6);
  });

  test.each([
    ['Amount claimed: £18,450.00', 1845000],
    ['Total claimed 1,320.00', 132000],
    ['Amount: GBP 2,000', 200000],
    ['Claim amount: 450', 45000],
    ['Total claim value: €75.50', 7550],
    ['Estimated cost: $1,999.99', 199999],
  ])('amount written as %s', async (line, minor) => {
    const r = await readLines(['Policy number: HH-1234567', line]);
    expect(r.amountClaimed.value).toBe(minor);
  });

  test('numeric dates are read month first when the organisation writes them that way', async () => {
    const lines = await extractPdfLines(await makeClaimPdf(['Date of loss: 03/10/2026']));
    expect(parseClaimForm(lines, { today: '2026-12-14', dateOrder: 'mdy' }).incidentDate.value).toBe('2026-03-10');
    expect(parseClaimForm(lines, { today: '2026-12-14' }).incidentDate.value).toBe('2026-10-03');
    const unambiguous = await extractPdfLines(await makeClaimPdf(['Date of loss: 25/11/2026']));
    expect(parseClaimForm(unambiguous, { today: '2026-12-14', dateOrder: 'mdy' }).incidentDate.value).toBe('2026-11-25');
  });

  test('an amount in a format it cannot read is left empty, not read as its last digits', async () => {
    const r = await readLines(['Policy number: HH-1234567', 'Amount claimed: 1.320,50']);
    expect(r.amountClaimed).toEqual({ value: null, confidence: 0 });
  });

  test('other name labels', async () => {
    expect((await readLines(['Name of insured: Jo Bloggs'])).policyholderName.value).toBe('Jo Bloggs');
    expect((await readLines(['Policy holder name - Sam O\'Neil'])).policyholderName.value).toBe("Sam O'Neil");
    expect((await readLines(['Claimant: Dr. Amy Chen'])).policyholderName.value).toBe('Dr. Amy Chen');
  });

  test('a labelled type of loss is mapped onto the six categories', async () => {
    expect((await readLines(['Cause of loss: Burst pipe'])).lossType.value).toBe('Water damage');
    expect((await readLines(['Type of claim: Burglary'])).lossType.value).toBe('Theft');
    expect((await readLines(['Nature of loss: Fire and smoke damage'])).lossType.value).toBe('Fire');
    expect((await readLines(['Type of loss: Storm'])).lossType.value).toBe('Storm');
    expect((await readLines(['Type of loss: Other'])).lossType.value).toBe('Other');
  });

  test.each([
    ['High winds during the storm lifted several roof tiles.', 'Storm'],
    ['A candle set the curtains on fire and smoke filled the lounge.', 'Fire'],
    ['Someone broke in through the back door and stole a laptop.', 'Theft'],
    ['The washing machine hose split and water leaked through the ceiling.', 'Water damage'],
    ['I dropped my phone and the screen cracked.', 'Accidental damage'],
    ['The fence needs repainting.', 'Other'],
  ])('type of loss is suggested from the description: %s', async (text, type) => {
    const r = await readLines(['Policy number: HH-1234567', 'Description:', text]);
    expect(r.lossType.value).toBe(type);
    expect(r.lossType.confidence).toBeLessThan(0.9);
  });

  test('multi-line description stops at the next label', async () => {
    const r = await readLines([
      'Details of incident:',
      'Water came through the kitchen ceiling',
      'into the living room below.',
      'Amount claimed: 500.00',
    ]);
    expect(r.description.value).toBe('Water came through the kitchen ceiling into the living room below.');
    expect(r.amountClaimed.value).toBe(50000);
  });

  test('missing values are null with zero confidence', async () => {
    const r = await readLines(['Policy number: HH-1234567', 'Policyholder: Ann Lee']);
    expect(r.amountClaimed).toEqual({ value: null, confidence: 0 });
    expect(r.incidentDate).toEqual({ value: null, confidence: 0 });
    expect(r.description).toEqual({ value: null, confidence: 0 });
  });

  test('an unlabelled policy-number-shaped token is found with low confidence', async () => {
    const r = await readLines(['Claim regarding HH-7654321 at my home', 'Policyholder: Ann Lee']);
    expect(r.policyNumber.value).toBe('HH-7654321');
    expect(r.policyNumber.confidence).toBeLessThanOrEqual(0.6);
  });

  test('a label without a usable value does not swallow the next label', async () => {
    const r = await readLines(['Policy number:', 'Policyholder: Ann Lee']);
    expect(r.policyNumber.value).toBeNull();
    expect(r.policyholderName.value).toBe('Ann Lee');
  });

  test('pdf without text fails processing with NoTextError', async () => {
    await expect(extractPdfLines(await makeImageOnlyPdf())).rejects.toBeInstanceOf(NoTextError);
  });

  test('a file that is not a PDF is rejected', async () => {
    await expect(extractPdfLines(Buffer.from('hello'))).rejects.toThrow();
  });
});
