import { stringSetParam } from '../rule-params.js';
import {
  selectSensitiveDetectors,
  TEST_CARD_PANS,
  type SensitiveCategory,
  type SensitiveContentKind,
  type SensitiveDetectorDefinition,
} from './detectors.js';

export interface SensitiveMatch {
  path?: string;
  category: SensitiveCategory;
  value: string;
  start: number;
  end: number;
}

/**
 * Collects every detector hit in `text`, including repeated occurrences of the
 * same value. Distinct counting across stream windows lives in the scanner's
 * {@link RedactionTokens} table, so this stays a pure per-text collector.
 *
 * Masks and keyed-hash surrogates contain characters (`*`) or shapes that no
 * detector matches, so a model echoing a replacement is never re-detected; no
 * synthetic-value recognition is needed during collection.
 */
export function collectSensitiveMatches(
  text: string,
  kind: SensitiveContentKind,
  params: Record<string, unknown> | undefined,
): SensitiveMatch[] {
  const detectors = selectSensitiveDetectors(kind, stringSetParam(params, 'categories'));
  if (!text || detectors.length === 0) return [];
  const allowed = allowedValueIndex(kind, params);
  const matches: SensitiveMatch[] = [];
  for (const detector of detectors) {
    if (!mayContainMatch(text, detector)) continue;
    for (const match of text.matchAll(detector.pattern)) {
      const value = match[0];
      if (detector.validate && !detector.validate(value)) continue;
      if (allowed.has(normalizeAllowedValue(detector.category, value))) continue;
      const start = match.index ?? 0;
      // A phone-shaped fragment inside a longer payment-card run belongs to
      // the card detector, even when the fragment itself is under 13 digits.
      if (
        detector.category === 'phone_number' &&
        sitsInsideLongDigitRun(text, start, start + value.length)
      ) {
        continue;
      }
      matches.push({ category: detector.category, value, start, end: start + value.length });
    }
  }
  return matches;
}

/**
 * True when the maximal digit/separator run surrounding [start, end) holds at
 * least 13 digits — the payment-card floor. Used to stop phone fragments of
 * grouped PANs (e.g. the first three groups of `4242 4242 4242 4242`) from
 * being reported as phone numbers.
 */
function sitsInsideLongDigitRun(text: string, start: number, end: number): boolean {
  const isRunChar = (char: string): boolean => /[0-9０-９\s.\-()]/.test(char);
  let left = start;
  while (left > 0 && isRunChar(text[left - 1]!)) left -= 1;
  let right = end;
  while (right < text.length && isRunChar(text[right]!)) right += 1;
  const digitCount = text.slice(left, right).replace(/[^0-9０-９]/g, '').length;
  return digitCount >= 13;
}

function allowedValueIndex(
  kind: SensitiveContentKind,
  params: Record<string, unknown> | undefined,
): Set<string> {
  const allowed = new Set<string>();
  const raw = params?.allowedValues;
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (typeof entry === 'string' && entry.trim()) allowed.add(entry.trim().toLowerCase());
    }
  }
  if (kind === 'pii' && params?.allowTestCards === true) {
    for (const pan of TEST_CARD_PANS) allowed.add(pan);
  }
  return allowed;
}

function normalizeAllowedValue(category: string, value: string): string {
  if (category === 'credit_card') return value.normalize('NFKC').replace(/\D/g, '');
  return value.toLowerCase();
}

/**
 * Whether a match is possible at all, decided by substring search alone. False
 * means the pattern provably cannot match, so the scan is skipped.
 */
function mayContainMatch(text: string, detector: SensitiveDetectorDefinition): boolean {
  const literals = detector.requiredLiterals;
  if (!literals?.length) return true;
  return literals.some((literal) => text.includes(literal));
}
