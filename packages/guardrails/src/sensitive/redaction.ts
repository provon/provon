import { RedactionTokens, type RedactionSource } from './redaction-tokens.js';
import type { SensitiveValueReplacer } from './pseudonym.js';
import { maskSensitiveValue } from './masking.js';
import type { RedactionMode } from './redaction-mode.js';
import type { SensitiveMatch } from './matches.js';

/**
 * The replacement applied to a match:
 * - `placeholder` (default): the exchange-local typed token;
 * - `masking`: the built-in partial mask, computed synchronously;
 * - `pseudonymization`: a value from the primed keyed-hash replacer, falling
 *   back to the placeholder token only when no replacement was primed.
 */
export interface MatchReplacement {
  mode: RedactionMode;
  replacer?: SensitiveValueReplacer;
}

/**
 * Splices stable replacements into text, right to left so offsets stay valid.
 * Every value is still registered in the exchange token table for distinct
 * counting; the rendered replacement depends on the redaction mode.
 */
export function redactWithMatches(
  text: string,
  matches: readonly SensitiveMatch[],
  tokens: RedactionTokens,
  source: RedactionSource = 'output',
  redaction: MatchReplacement = { mode: 'placeholder' },
): string {
  for (const match of [...matches].sort((left, right) => left.start - right.start)) {
    tokens.assign(match, source);
  }
  let redacted = text;
  for (const match of [...matches].sort((left, right) => right.start - left.start)) {
    redacted = redacted.slice(0, match.start) + replacementFor(match) + redacted.slice(match.end);
  }
  return redacted;
  function replacementFor(match: SensitiveMatch): string {
    if (redaction.mode === 'masking') return maskSensitiveValue(match.category, match.value);
    if (redaction.mode === 'pseudonymization') {
      return (
        redaction.replacer?.replacementFor(match.category, match.value) ??
        tokens.tokenFor(match, source)
      );
    }
    return tokens.tokenFor(match, source);
  }
}
