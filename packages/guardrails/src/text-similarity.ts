/**
 * Small dependency-free text similarity primitives shared by the word-list
 * and system-prompt-leakage guardrails. Everything here is synchronous and
 * bounded: callers supply a small edit-distance cap so scans over megabyte
 * bodies stay linear in practice.
 */

/** NFKC-normalised, lower-cased comparison form. */
/**
 * Small dependency-free text similarity primitives shared by the word-list
 * and system-prompt-leakage guardrails. Everything here is synchronous and
 * bounded: callers supply a small edit-distance cap so scans over megabyte
 * bodies stay linear in practice.
 */

/** NFKC-normalised, lower-cased comparison form. */
export function normalizedText(value: string): string {
  return value.normalize('NFKC').toLowerCase();
}

/**
 * Levenshtein edit distance with an early-exit cap. Once every live cell is
 * provably above `cap`, the exact distance cannot matter to the caller and
 * `cap + 1` is returned instead. Length differences beyond the cap short
 * circuit without allocating the matrix.
 */
export function boundedLevenshtein(left: string, right: string, cap: number): number {
  if (left === right) return 0;
  if (Math.abs(left.length - right.length) > cap) return cap + 1;

  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let row = 1; row <= left.length; row += 1) {
    const current: number[] = [row];
    let rowMinimum = row;
    for (let column = 1; column <= right.length; column += 1) {
      const substitutionCost = left[row - 1] === right[column - 1] ? 0 : 1;
      current[column] = Math.min(
        current[column - 1]! + 1, // insertion
        previous[column]! + 1, // deletion
        previous[column - 1]! + substitutionCost,
      );
      if (current[column]! < rowMinimum) rowMinimum = current[column]!;
    }
    if (rowMinimum > cap) return cap + 1;
    previous = current;
  }
  return previous[right.length]!;
}

/**
 * Normalised Levenshtein similarity on a 0–100 scale, in the spirit of
 * rapidfuzz `fuzz.ratio`: identical strings score 100, maximally different
 * strings approach 0. The edit distance is bounded by the longer string, so
 * the result is always exact for this normalisation.
 */
export function similarityRatio(left: string, right: string): number {
  const longest = Math.max(left.length, right.length);
  if (longest === 0) return 100;
  const distance = boundedLevenshtein(left, right, longest);
  return Math.round((1 - distance / longest) * 100);
}
