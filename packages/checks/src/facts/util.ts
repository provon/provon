import type { CompiledLexicon, LexiconTableKey } from '../lexicon/types.js';
import { words, wordParts } from './tokenize.js';

/** Join every cue source of a table into a single `(?:a|b|c)` alternation group. */
export function alternationSource(lexicon: CompiledLexicon, table: LexiconTableKey): string {
  const sources = lexicon.cues(table).map((cue) => cue.pattern.source);
  if (sources.length === 0) return '(?!)'; // matches nothing when the table is empty
  return sources.length === 1 ? sources[0]! : sources.map((s) => `(?:${s})`).join('|');
}

export function visit(
  value: unknown,
  path: string[],
  visitor: (value: unknown, path: string[]) => void,
): void {
  visitor(value, path);
  if (Array.isArray(value)) {
    value.forEach((item, index) => visit(item, [...path, String(index)], visitor));
    return;
  }
  if (!isRecord(value)) return;
  for (const [key, child] of Object.entries(value)) visit(child, [...path, key], visitor);
}

export function visitRecords(
  value: unknown,
  path: string[],
  visitor: (value: Record<string, unknown>, path: string[]) => void,
): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => visitRecords(item, [...path, String(index)], visitor));
    return;
  }
  if (!isRecord(value)) return;
  visitor(value, path);
  for (const [key, child] of Object.entries(value)) {
    visitRecords(child, [...path, key], visitor);
  }
}

/** Follow a structured path (which may include numeric array indices) and
 * return the array at the end, or null when the path does not resolve to one. */
export function arrayAtPath(value: unknown, path: readonly string[]): unknown[] | null {
  let current: unknown = value;
  for (const segment of path) {
    if (Array.isArray(current)) {
      const index = Number(segment);
      if (!Number.isInteger(index)) return null;
      current = current[index];
    } else if (isRecord(current)) {
      current = current[segment];
    } else {
      return null;
    }
    if (current === null || current === undefined) return null;
  }
  return Array.isArray(current) ? current : null;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function dedupeBy<T>(values: readonly T[], key: (value: T) => string): T[] {
  return [...new Map(values.map((value) => [key(value), value])).values()];
}

export function tokens(value: string): string[] {
  return words(value);
}

export function normalizedAction(value: string): string {
  return wordParts(value)
    .map((token) => token.replace(/(?:ied)$/i, 'y').replace(/(?:ed|ing|s)$/i, ''))
    .filter(Boolean)
    .join('_');
}

export function normalizedField(value: string): string {
  return wordParts(value).join('_');
}

export function singularize(word: string): string {
  const w = word.toLowerCase();
  if (w.endsWith('ies')) return w.slice(0, -3) + 'y';
  if (w.endsWith('es') && w.length > 3) return w.slice(0, -2);
  if (w.endsWith('s') && w.length > 3) return w.slice(0, -1);
  return w;
}

export function parseJson(value: string | null): unknown {
  if (!value) return null;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

export function structuredValue(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  return parseJson(value);
}

export function numberWord(value: string): number | null {
  const words: Record<string, number> = {
    one: 1,
    two: 2,
    three: 3,
    four: 4,
    five: 5,
    six: 6,
    seven: 7,
    eight: 8,
    nine: 9,
    ten: 10,
    eleven: 11,
    twelve: 12,
  };
  if (value in words) return words[value]!;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
}
