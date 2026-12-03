/** Rejects an empty or mistyped word list at settings write time (400). */
export function assertWordListParams(params: Record<string, unknown> | undefined): void {
  const words = params?.words;
  if (
    !Array.isArray(words) ||
    words.filter((entry) => typeof entry === 'string' && entry.trim().length > 0).length === 0
  ) {
    throw new Error('word-list guardrail requires a non-empty params.words string array');
  }
  const distance = params?.maxEditDistance;
  if (
    distance !== undefined &&
    (typeof distance !== 'number' || !Number.isInteger(distance) || distance < 0 || distance > 2)
  ) {
    throw new Error('word-list guardrail maxEditDistance must be an integer between 0 and 2');
  }
}

interface WordListTerms {
  /** Every configured term, used for exact phrase/word matching. */
  exact: string[];
  /** Single-word terms eligible for fuzzy matching, normalised. */
  fuzzy: string[];
  maxEditDistance: number;
}

export function resolveTerms(config: Record<string, unknown> | undefined): WordListTerms {
  const rawWords = Array.isArray(config?.words) ? config!.words : [];
  const exact = [
    ...new Set(
      rawWords
        .filter((entry): entry is string => typeof entry === 'string')
        .map((entry) => entry.trim())
        .filter(Boolean),
    ),
  ];
  const maxEditDistance =
    typeof config?.maxEditDistance === 'number' &&
    Number.isInteger(config.maxEditDistance) &&
    config.maxEditDistance >= 0 &&
    config.maxEditDistance <= 2
      ? config.maxEditDistance
      : DEFAULT_MAX_EDIT_DISTANCE;
  const fuzzy =
    maxEditDistance === 0
      ? []
      : exact
          .filter((term) => !/\s/.test(term) && term.length >= MIN_FUZZY_TERM_LENGTH)
          .map(normalizedText);
  return { exact, fuzzy, maxEditDistance };
}

const DEFAULT_MAX_EDIT_DISTANCE = 1;
const MIN_FUZZY_TERM_LENGTH = 3;
import { normalizedText } from '../../text-similarity.js';
