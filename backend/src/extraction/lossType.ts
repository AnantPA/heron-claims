import type { LossType } from '../db/types.js';

// Phrases are matched before single words, and removed once counted, so "broke in" counts as theft
// and not also as accidental damage.
const KEYWORDS: Record<Exclude<LossType, 'Other'>, string[]> = {
  'Water damage': [
    'escape of water', 'washing machine', 'burst pipe', 'water damage', 'water', 'leak', 'leaking', 'leaked', 'leaks',
    'pipe', 'pipes', 'burst', 'hose', 'overflow', 'overflowed', 'overflowing', 'damp', 'plumbing', 'radiator',
    'toilet', 'dishwasher', 'soaked', 'drip', 'dripping', 'sink', 'boiler', 'tank', 'shower', 'bath',
  ],
  Fire: [
    'chip pan', 'fire brigade', 'fire', 'smoke', 'burn', 'burnt', 'burned', 'burning', 'flame', 'flames', 'scorch',
    'scorched', 'blaze', 'candle', 'charred', 'ignited', 'arson',
  ],
  Theft: [
    'broke in', 'broken into', 'break-in', 'break in', 'forced entry', 'stolen', 'theft', 'steal', 'stole', 'taken',
    'burglary', 'burgled', 'burglar', 'burglars', 'robbed', 'robbery', 'thief', 'thieves', 'intruder', 'intruders',
    'missing', 'pickpocket', 'snatched',
  ],
  Storm: [
    'heavy rain', 'high winds', 'fallen tree', 'tree fell', 'roof tiles', 'storm', 'stormy', 'wind', 'winds', 'gale',
    'gust', 'gusts', 'hail', 'hailstones', 'lightning', 'flood', 'flooding', 'flooded', 'rainfall', 'tornado',
    'hurricane', 'blown',
  ],
  'Accidental damage': [
    'knocked over', 'accidental damage', 'accident', 'accidentally', 'dropped', 'drop', 'spilled', 'spilt', 'spill',
    'knocked', 'cracked', 'smashed', 'broke', 'broken', 'tipped', 'slipped', 'impact', 'crashed', 'dented', 'stained',
    'shattered', 'chipped',
  ],
};

// Words a form might put in a "Type of loss" field, mapped onto the six categories.
const LABEL_SYNONYMS: Array<[RegExp, LossType]> = [
  [/\b(water|escape of water|burst|leak|pipe|plumbing|flood(ed)? from)\b/, 'Water damage'],
  [/\b(fire|smoke|burn|blaze|arson)\b/, 'Fire'],
  [/\b(theft|burglary|stolen|robbery|break-?in|burglar)/, 'Theft'],
  [/\b(storm|wind|gale|hail|lightning|flood|weather|tempest)\b/, 'Storm'],
  [/\b(accident(al)?|impact|dropped|spill|breakage)\b/, 'Accidental damage'],
  [/\bother\b/, 'Other'],
];

const CANONICAL: Record<string, LossType> = {
  'water damage': 'Water damage',
  fire: 'Fire',
  theft: 'Theft',
  storm: 'Storm',
  'accidental damage': 'Accidental damage',
  other: 'Other',
};

/** Maps the value of a "Type of loss" field. Exact category names are certain; synonyms less so. */
export function mapLabelledLossType(value: string): { value: LossType; confidence: number } | null {
  const v = value.toLowerCase().trim().replace(/[.:]$/, '');
  if (CANONICAL[v]) return { value: CANONICAL[v], confidence: 0.95 };
  for (const [re, type] of LABEL_SYNONYMS) if (re.test(v)) return { value: type, confidence: 0.85 };
  return null;
}

function escape(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Suggests a type of loss from free text by keyword scoring. Confidence reflects how clear-cut it is. */
export function suggestLossType(text: string): { value: LossType; confidence: number } {
  let remaining = ` ${text.toLowerCase().replace(/[^a-z0-9'\- ]+/g, ' ')} `;
  const scores = new Map<LossType, number>();
  // Longest phrases first across all categories.
  const all = Object.entries(KEYWORDS)
    .flatMap(([type, words]) => words.map((w) => [type as LossType, w] as const))
    .sort((a, b) => b[1].length - a[1].length);
  for (const [type, word] of all) {
    const re = new RegExp(`(?<=[^a-z])${escape(word)}(?=[^a-z])`, 'g');
    const hits = remaining.match(re)?.length ?? 0;
    if (hits) {
      scores.set(type, (scores.get(type) ?? 0) + hits);
      remaining = remaining.replace(re, ' ');
    }
  }
  const ranked = [...scores.entries()].sort((a, b) => b[1] - a[1]);
  if (!ranked.length) return { value: 'Other', confidence: 0.3 };
  const [top, second] = ranked;
  if (second && second[1] === top[1]) {
    return { value: top[0], confidence: 0.35 };
  }
  let confidence = 0.5 + 0.08 * Math.min(top[1] - 1, 3);
  if (second) confidence -= 0.1;
  return { value: top[0], confidence: Math.round(Math.min(confidence, 0.8) * 100) / 100 };
}
