/**
 * Generic adapter normalization for tool-result / preview text.
 *
 * This is the source-agnostic cleanup the detector layer consumes before
 * reading a result: it strips model "think"/meta narration that leaked into the
 * result field, drops shell warnings/noise that are not part of the actual
 * result, flattens nested object results into readable text, and produces a
 * stable near-duplicate fingerprint so equivalent results collapse together.
 *
 * It deliberately hardcodes no task, case, or source name — only structural
 * markers (think tags, meta prefixes, shell warning lines, JSON nesting).
 */

/** `<think>...</think>` (and variant casings) that leaked into a result field. */
const THINK_BLOCK = /<think\b[\s\S]*?<\/think\s*>/gi;
/** Leading meta/narration markers some adapters prepend to a result. */
const META_PREFIX = /^\s*(?:\[meta\]|\[system\]|<!--[^>]*-->)\s*/i;
/** Shell warning / deprecation lines that are noise, not the result payload. */
const SHELL_WARNING_LINE =
  /^\s*(?:warning\s*:|\s*\*+\s*warning|\s*deprecated[:!]|\s*node:warning|\s*\(node:\d+\)|npm warn|\s*npm warn|\s*deprecated\s*$).*/i;
/** Strings that signal an inert/empty result. */
const EMPTY_RESULT =
  /^\s*(?:no output|(?:command )?exited? (?:with code 0|successfully)|ok|null|undefined|\{\}|nil)\s*$/i;

/** Recursively stringify an arbitrarily nested result into readable text. */
export function flattenResult(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value))
    return value
      .map((entry) => flattenResult(entry))
      .filter(Boolean)
      .join('\n');
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    // Prefer an obvious result payload key when present.
    const preferred = record.output ?? record.result ?? record.stdout ?? record.content;
    if (preferred !== undefined) return flattenResult(preferred);
    return Object.entries(record)
      .map(([key, v]) => `${key}: ${flattenResult(v)}`)
      .filter((line) => !line.endsWith(': '))
      .join('\n');
  }
  return String(value);
}

/**
 * Normalize a raw result/preview string: strip think blocks and meta prefixes,
 * drop shell warning lines, collapse blank runs, and return null when nothing
 * meaningful remains (an inert/empty result).
 */
export function normalizeResultText(raw: unknown): string | null {
  let text = flattenResult(raw);
  text = text.replace(THINK_BLOCK, '');
  // Strip meta prefixes repeatedly (some adapters nest them).
  let prev = '';
  while (prev !== text) {
    prev = text;
    text = text.replace(META_PREFIX, '');
  }
  const lines = text
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line.trim() !== '')
    .filter((line) => !SHELL_WARNING_LINE.test(line));
  const joined = lines.join('\n').trim();
  if (joined === '' || EMPTY_RESULT.test(joined)) return null;
  return joined;
}

/**
 * A near-duplicate fingerprint for result text: lowercase, whitespace-collapsed,
 * punctuation-stripped. Two results that differ only in spacing/case/punctuation
 * (or a trailing shell warning) collapse to the same key for dedupe.
 */
export function resultFingerprint(text: string | null | undefined): string {
  const normalized = normalizeResultText(text) ?? '';
  return normalized
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}
