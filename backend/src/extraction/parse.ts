import type { LossType } from '../db/types.js';
import { parseAmount } from './amounts.js';
import { parseDate, type DateOrder } from './dates.js';
import { mapLabelledLossType, suggestLossType } from './lossType.js';

export interface ParsedField<T> {
  value: T | null;
  /** 0–1: how sure the extraction is of this value (0 when nothing was found). */
  confidence: number;
}

export interface ParsedForm {
  policyNumber: ParsedField<string>;
  policyholderName: ParsedField<string>;
  incidentDate: ParsedField<string>;
  /** Minor units (pence/cents). */
  amountClaimed: ParsedField<number>;
  lossType: ParsedField<LossType>;
  description: ParsedField<string>;
}

type FieldKey = keyof ParsedForm;

interface LabelDef {
  field: FieldKey;
  re: RegExp;
  /** Generic labels ("Amount", "Name", "Total") are less trustworthy than specific ones. */
  generic: boolean;
}

function def(field: FieldKey, source: string, generic = false): LabelDef {
  // label, then a separator (colon/dash, or just whitespace, or end of line), then the value.
  return { field, generic, re: new RegExp(`^(?:${source})(\\s*[:\\-–—]\\s*|\\s+|$)(.*)$`, 'i') };
}

// Specific labels are tried before generic ones.
const LABELS: LabelDef[] = [
  def('policyNumber', String.raw`policy\s*(?:number|no\.?|num\.?|#|ref(?:erence)?(?:\s*(?:no\.?|number))?)`),
  def(
    'policyholderName',
    String.raw`(?:policy\s*holder|policyholder)(?:'?s)?(?:\s+name)?|name\s+of\s+(?:the\s+)?(?:insured|policy\s*holder|policyholder|claimant)|insured(?:'?s)?(?:\s+(?:name|party|person))?|claimant(?:'?s)?(?:\s+name)?|full\s+name|customer\s+name`,
  ),
  def(
    'incidentDate',
    String.raw`date\s+of\s+(?:the\s+)?(?:incident|loss|damage|event|occurrence|accident|theft|fire|storm|burglary)|(?:incident|loss|damage|event|accident)\s+date|when\s+did\s+(?:it|this|the\s+\w+)\s+(?:happen|occur)\??|date\s+(?:it\s+)?(?:happened|occurred)`,
  ),
  def(
    'amountClaimed',
    String.raw`(?:total\s+)?amount\s+(?:being\s+)?claimed|amount\s+of\s+(?:the\s+)?claim|total\s+claim(?:ed)?(?:\s+(?:amount|value))?|claim(?:ed)?\s+(?:amount|value|total)|total\s+(?:amount|value|cost)(?:\s+claimed)?|value\s+of\s+(?:the\s+)?claim|sum\s+claimed`,
  ),
  def(
    'lossType',
    String.raw`type\s+of\s+(?:loss|claim|damage|incident|event)|(?:loss|claim|damage|incident|peril)\s+type|cause\s+of\s+(?:the\s+)?(?:loss|damage)|nature\s+of\s+(?:the\s+)?(?:loss|claim|damage|incident)|peril`,
  ),
  def(
    'description',
    String.raw`description(?:\s+of\s+(?:the\s+)?(?:loss|incident|damage|events?|claim|what\s+happened))?|what\s+happened\??|details(?:\s+of\s+(?:the\s+)?(?:loss|incident|claim|damage|event))?|(?:incident|loss|claim)\s+details|circumstances(?:\s+of\s+(?:the\s+)?(?:loss|incident))?|how\s+did\s+(?:it|this|the\s+\w+)\s+happen\??|narrative|please\s+describe\s+what\s+happened`,
  ),
  def('amountClaimed', String.raw`amount|total|estimated\s+(?:cost|value|loss)(?:\s+of\s+repairs?)?|cost\s+of\s+repairs?`, true),
  def('policyholderName', String.raw`name`, true),
];

const STOP_RE = /^(signed|signature|declaration|date signed|i declare|i confirm|page \d+|for office use)/i;
const POLICY_STRICT = /\b([A-Z]{1,4}[- ]?\d{4,12})\b/i;
const POLICY_LOOSE = /^([A-Z0-9][A-Z0-9\-/]{3,29})\b/i;
const NAME_RE = /^[A-Za-z][A-Za-z'’.\- ]*[A-Za-z.]$/;

interface LabelMatch {
  def: LabelDef;
  rest: string;
  /** True when the label was followed by ":" or "-" (or ended the line), not just whitespace. */
  strongSeparator: boolean;
}

/** Parses a raw value for a field; null when it does not look like that kind of value. */
/** What the reader knows about the form: the day it arrived, and how its organisation writes dates. */
interface ReadOpts {
  today?: string;
  dateOrder: DateOrder;
}

function parseValue(field: FieldKey, raw: string, o: ReadOpts): ParsedField<any> | null {
  const text = raw.trim();
  switch (field) {
    case 'policyNumber': {
      const strict = POLICY_STRICT.exec(text);
      if (strict && text.toUpperCase().startsWith(strict[1].toUpperCase())) return { value: strict[1].toUpperCase(), confidence: 0.95 };
      const loose = POLICY_LOOSE.exec(text);
      if (loose && /\d/.test(loose[1])) return { value: loose[1].toUpperCase(), confidence: 0.7 };
      return null;
    }
    case 'policyholderName': {
      const name = text.replace(/[,;]+$/, '').trim();
      const words = name.split(/\s+/).filter(Boolean);
      if (!NAME_RE.test(name) || words.length > 6 || name.length > 100) return null;
      return { value: name, confidence: words.length >= 2 ? 0.9 : 0.6 };
    }
    case 'incidentDate': {
      if (!/^[\s(]*(\d|[a-z])/i.test(text)) return null;
      const d = parseDate(text, o.dateOrder);
      if (!d) return null;
      let confidence = 0.95 * d.certainty;
      if (o.today && d.iso > o.today) confidence *= 0.5;
      return { value: d.iso, confidence };
    }
    case 'amountClaimed': {
      if (!/^\s*(£|\$|€|GBP|USD|EUR)?\s?\d/i.test(text)) return null;
      const a = parseAmount(text);
      if (!a) return null;
      return { value: a.minor, confidence: a.hasCurrency ? 0.95 : 0.9 };
    }
    case 'lossType':
      return mapLabelledLossType(text);
    case 'description':
      return text ? { value: text, confidence: 0.9 } : null;
  }
}

function matchLabel(line: string, o: ReadOpts): LabelMatch | null {
  for (const d of LABELS) {
    const m = d.re.exec(line);
    if (!m) continue;
    const sep = m[1];
    const rest = (m[2] ?? '').trim();
    const strongSeparator = /[:\-–—]/.test(sep) || rest === '';
    // "Total claimed 1,320.00": with only whitespace after the label, accept it only if the rest
    // really is a value of that kind — otherwise "Total 3 rooms…" in a description would match.
    if (!strongSeparator && d.field !== 'description' && !parseValue(d.field, rest, o)) continue;
    if (!strongSeparator && d.field === 'description') continue;
    return { def: d, rest, strongSeparator };
  }
  return null;
}

const empty = <T>(): ParsedField<T> => ({ value: null, confidence: 0 });
const round = (n: number) => Math.round(n * 100) / 100;

/**
 * Finds the claim values in the text lines of a claim form. Handles label variants ("Policy no.",
 * "Insured", "Date of loss", "Total claimed"…), values on the same or the next line, dates and
 * amounts in several formats, and suggests the type of loss from the description when the form
 * has no "Type of loss". `today` (YYYY-MM-DD) lowers confidence for incident dates in the future;
 * `dateOrder` says how to read numeric dates such as 03/10/2026 (day first unless 'mdy').
 */
export function parseClaimForm(rawLines: string[], opts: { today?: string; dateOrder?: DateOrder } = {}): ParsedForm {
  const lines = rawLines.map((l) => l.replace(/\s+/g, ' ').trim());
  const o: ReadOpts = { today: opts.today, dateOrder: opts.dateOrder ?? 'dmy' };
  const found: Partial<Record<FieldKey, ParsedField<any> & { generic: boolean }>> = {};
  let labelledLossTypeText: string | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    const match = matchLabel(line, o);
    if (!match) continue;
    const field = match.def.field;
    const existing = found[field];
    if (existing && !(existing.generic && !match.def.generic)) continue;

    if (field === 'description') {
      const parts = match.rest ? [match.rest] : [];
      let j = i + 1;
      for (; j < lines.length; j++) {
        const next = lines[j];
        if (!next) continue;
        if (STOP_RE.test(next) || matchLabel(next, o)) break;
        parts.push(next);
      }
      const text = parts.join(' ').trim().slice(0, 2000);
      if (text) found.description = { value: text, confidence: 0.9, generic: false };
      i = j - 1;
      continue;
    }

    let raw = match.rest;
    let fromNextLine = false;
    if (!raw) {
      const next = lines[i + 1];
      if (next && !matchLabel(next, o)) {
        raw = next;
        fromNextLine = true;
      }
    }
    if (!raw) continue;
    if (field === 'lossType') labelledLossTypeText = raw;
    let parsed = parseValue(field, raw, o);
    if (!parsed && field === 'policyholderName' && match.strongSeparator) {
      parsed = { value: raw.slice(0, 200), confidence: 0.4 };
    }
    if (!parsed) continue;
    let confidence = parsed.confidence;
    if (match.def.generic) confidence *= 0.8;
    if (fromNextLine) confidence *= 0.95;
    found[field] = { value: parsed.value, confidence, generic: match.def.generic };
    if (fromNextLine) i++;
  }

  const result: ParsedForm = {
    policyNumber: empty(),
    policyholderName: empty(),
    incidentDate: empty(),
    amountClaimed: empty(),
    lossType: empty(),
    description: empty(),
  };
  for (const key of Object.keys(found) as FieldKey[]) {
    const f = found[key]!;
    (result[key] as ParsedField<unknown>) = { value: f.value, confidence: round(f.confidence) };
  }

  // Fallbacks for values with no recognisable label (low confidence).
  const unlabelled = lines.filter((l) => l && !matchLabel(l, o));
  if (result.policyNumber.value === null) {
    for (const l of lines) {
      const m = POLICY_STRICT.exec(l);
      if (m && /[A-Z]/i.test(m[1])) {
        result.policyNumber = { value: m[1].toUpperCase(), confidence: 0.5 };
        break;
      }
    }
  }
  if (result.amountClaimed.value === null) {
    const amounts = new Set<number>();
    for (const l of unlabelled) {
      for (const m of l.matchAll(/(£|\$|€)\s?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?/g)) {
        const a = parseAmount(m[0]);
        if (a) amounts.add(a.minor);
      }
    }
    if (amounts.size === 1) result.amountClaimed = { value: [...amounts][0], confidence: 0.4 };
  }
  if (result.incidentDate.value === null) {
    const dates = new Set<string>();
    for (const l of unlabelled) {
      const d = parseDate(l, o.dateOrder);
      if (d) dates.add(d.iso);
    }
    if (dates.size === 1) result.incidentDate = { value: [...dates][0], confidence: 0.4 };
  }
  if (result.description.value === null) {
    const candidates = unlabelled.filter((l) => l.split(' ').length >= 8 && !STOP_RE.test(l));
    const longest = candidates.sort((a, b) => b.length - a.length)[0];
    if (longest) result.description = { value: longest.slice(0, 2000), confidence: 0.4 };
  }

  // Type of loss: an explicit, recognised label wins; otherwise suggest from the description
  // (or the labelled text that did not map onto a category, or the whole form).
  if (result.lossType.value === null) {
    const basis = [labelledLossTypeText, result.description.value].filter(Boolean).join(' ') || unlabelled.join(' ');
    const suggestion = suggestLossType(basis);
    result.lossType = { value: suggestion.value, confidence: suggestion.confidence };
  }
  return result;
}
