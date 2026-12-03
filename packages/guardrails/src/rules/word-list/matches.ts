import { boundedLevenshtein, normalizedText } from '../../text-similarity.js';
import { resolveTerms } from './config.js';
const MIN_FUZZY_TERM_LENGTH = 3;
const WORD_RUN_PATTERN = /[\p{L}\p{N}]+/gu;
export interface WordListMatch {
  path?: string;
  category: 'banned_word';
  value: string;
  start: number;
  end: number;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Collects every banned-term occurrence in `text`, including repeats. Ranges
 * are de-overlapped (exact phrase wins over a fuzzy token inside it) and
 * sorted by offset so right-to-left splicing stays correct.
 */
export function collectWordListMatches(
  text: string,
  config: Record<string, unknown> | undefined,
): WordListMatch[] {
  if (!text) return [];
  const terms = resolveTerms(config);
  const ranges: WordListMatch[] = [];

  for (const term of terms.exact) {
    const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(term)}(?![\\p{L}\\p{N}])`, 'giu');
    for (const match of text.matchAll(pattern)) {
      const start = match.index ?? 0;
      ranges.push({
        category: 'banned_word',
        value: match[0],
        start,
        end: start + match[0].length,
      });
    }
  }

  if (terms.fuzzy.length > 0) {
    for (const token of text.matchAll(WORD_RUN_PATTERN)) {
      const start = token.index ?? 0;
      const value = token[0];
      if (!value || value.length < MIN_FUZZY_TERM_LENGTH) continue;
      const normalizedToken = normalizedText(value);
      for (const term of terms.fuzzy) {
        // A longer token (e.g. `contoso2`) is a different word, not a typo:
        // only substitutions and deletions qualify, never appending word
        // characters, which the exact tier's word boundaries already reject.
        if (normalizedToken.length > term.length) continue;
        if (term.length - normalizedToken.length > terms.maxEditDistance) continue;
        if (
          boundedLevenshtein(normalizedToken, term, terms.maxEditDistance) <= terms.maxEditDistance
        ) {
          ranges.push({ category: 'banned_word', value, start, end: start + value.length });
          break;
        }
      }
    }
  }

  ranges.sort((left, right) => left.start - right.start || right.end - left.end);
  const deduped: WordListMatch[] = [];
  for (const range of ranges) {
    const previous = deduped[deduped.length - 1];
    if (previous && range.start < previous.end) continue;
    deduped.push(range);
  }
  return deduped;
}
