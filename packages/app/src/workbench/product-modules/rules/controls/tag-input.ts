/**
 * Parsing and formatting for tag-style rule lists.
 *
 * Rule lists are persisted as comma-separated strings (guardrail
 * `stringList` params and semantic-policy drafts) or newline-joined keyword
 * text (diagnostic drafts). The TagInput editor works on string arrays, so
 * these helpers are the single bridge between the wire/draft formats and the
 * chip model.
 */

/** Split free-form list text on commas and line breaks, trimming blanks. */
export function splitTagTokens(raw: string): string[] {
  return raw
    .split(/[,\n\r]+/)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

/** Trim, drop empties and de-duplicate case-insensitively, keeping first casing. */
export function normalizeTags(tokens: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const token of tokens) {
    const value = token.trim();
    if (!value) continue;
    const key = value.toLocaleLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(value);
  }
  return result;
}

/** Coerce a string (comma/newline list) or string array into unique tags. */
export function parseTagList(raw: string | readonly string[] | null | undefined): string[] {
  if (Array.isArray(raw)) return normalizeTags(raw.map((entry) => String(entry)));
  if (typeof raw === 'string') return normalizeTags(splitTagTokens(raw));
  return [];
}

/** Guardrail stringList params and semantic drafts persist as comma+space. */
export function joinCommaTags(tags: readonly string[]): string {
  return tags.join(', ');
}

/** Diagnostic keyword drafts persist as one keyword per line. */
export function joinLineTags(tags: readonly string[]): string {
  return tags.join('\n');
}
