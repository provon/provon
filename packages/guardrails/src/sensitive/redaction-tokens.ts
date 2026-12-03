import type { SensitiveMatch } from './matches.js';
import {
  detectorForCategory,
  FALLBACK_PLACEHOLDER_LABEL,
  PLACEHOLDER_LABELS,
} from './detectors.js';
/**
 * Where a redacted value entered the exchange. Only values the caller itself
 * submitted (`input`) may be unmasked back onto the client response; values the
 * model produced (`output`) stay redacted even when unmasking is enabled.
 */
export type RedactionSource = 'input' | 'output';

/**
 * Placeholder labels form a closed set owned by the detector registry:
 * restore/fragment scans only match those labels, so ordinary prose and
 * HTML-like tags are never mistaken for placeholders.
 */
function placeholderLabel(category: string): string {
  return detectorForCategory(category)?.placeholderLabel ?? FALLBACK_PLACEHOLDER_LABEL;
}

/**
 * Exchange-local stable placeholders. The same matched value always receives
 * the same token within one body or streamed exchange, while distinct values
 * get distinct per-category numbers, so a redacted conversation keeps its
 * referential structure (`<EMAIL_ADDRESS_1>` … `<EMAIL_ADDRESS_2>`).
 *
 * The table is deliberately per-exchange: it is never persisted or emitted in
 * telemetry, so a token cannot become a cross-request identifier that itself
 * tracks the person behind the value.
 */
export class RedactionTokens {
  private readonly tokenByKey = new Map<string, string>();
  private readonly counters = new Map<string, number>();
  /** Reverse lookup restricted to caller-submitted values eligible for unmasking. */
  private readonly restorableValueByToken = new Map<string, string>();
  readonly seenKeys = new Set<string>();

  static key(category: string, value: string): string {
    return `${category}:${value}`;
  }

  assign(
    match: Pick<SensitiveMatch, 'category' | 'value'>,
    source: RedactionSource = 'output',
  ): string {
    const key = RedactionTokens.key(match.category, match.value);
    const existing = this.tokenByKey.get(key);
    if (existing) {
      // An input-side re-detection upgrades an output-only entry to restorable.
      if (source === 'input' && !this.restorableValueByToken.has(existing)) {
        this.restorableValueByToken.set(existing, match.value);
      }
      return existing;
    }
    const number = (this.counters.get(match.category) ?? 0) + 1;
    this.counters.set(match.category, number);
    const token = `<${placeholderLabel(match.category)}_${number}>`;
    this.tokenByKey.set(key, token);
    this.seenKeys.add(key);
    if (source === 'input') this.restorableValueByToken.set(token, match.value);
    return token;
  }

  tokenFor(
    match: Pick<SensitiveMatch, 'category' | 'value'>,
    source: RedactionSource = 'output',
  ): string {
    const key = RedactionTokens.key(match.category, match.value);
    return this.tokenByKey.get(key) ?? this.assign(match, source);
  }

  /** True when at least one caller-submitted value can be restored on delivery. */
  get hasRestorableValues(): boolean {
    return this.restorableValueByToken.size > 0;
  }

  /**
   * Distinct redacted values per detector category. One distinct value counts
   * once even when it reappears across chunks, so the total is the number of
   * identities the exchange replaced, not the number of textual occurrences.
   */
  redactionCounts(): { total: number; byCategory: Record<string, number> } {
    const byCategory = Object.fromEntries(this.counters);
    const total = [...this.counters.values()].reduce((sum, count) => sum + count, 0);
    return { total, byCategory };
  }

  /**
   * Replaces redaction tokens with the caller's original values. Tokens the
   * model produced itself (output provenance) and any unknown token are left
   * untouched, so unmasking can never return a value the caller did not submit.
   */
  restore(text: string): string {
    if (this.restorableValueByToken.size === 0) return text;
    return text.replace(
      PLACEHOLDER_TOKEN_PATTERN,
      (token) => this.restorableValueByToken.get(token) ?? token,
    );
  }
}

const PLACEHOLDER_LABEL_UNION = PLACEHOLDER_LABELS.join('|');
const PLACEHOLDER_TOKEN_PATTERN = new RegExp(`<(?:${PLACEHOLDER_LABEL_UNION})_\\d+>`, 'g');

/**
 * Every prefix of every closed label of length 2+, longest first, so a
 * placeholder torn apart mid-label (including inside a framed SSE event, where
 * frame characters immediately follow the tear) is still recognised.
 */
const PLACEHOLDER_PREFIXES = [
  ...new Set(
    PLACEHOLDER_LABELS.flatMap((label) => {
      const prefixes: string[] = [];
      for (let length = label.length; length >= 2; length -= 1)
        prefixes.push(label.slice(0, length));
      return prefixes;
    }),
  ),
].sort((left, right) => right.length - left.length);
const PLACEHOLDER_PREFIX_UNION = PLACEHOLDER_PREFIXES.join('|');

/**
 * Locates an unclosed placeholder that a transport split may have torn apart,
 * or -1 when the text is free of placeholder fragments.
 *
 * Two fragment shapes are recognised:
 * 1. `<` plus any closed-label prefix of length 2+ (optionally followed by `_`
 *    and a prefix of its number) whose next character cannot continue the
 *    grammar (JSON quote/bracket, lowercase prose, whitespace, end of text).
 *    A closing `>` directly after the prefix is a real tag and never matches.
 * 2. A one-character or empty lead (`<`, `<E`) that can only be a cross-boundary
 *    fragment when it ends the text; ordinary HTML such as `<DIV>` is not a
 *    closed-label prefix and is never held.
 *
 * Mid-text false positives only delay delivery until the fragment fails to
 * close, at which point the bytes are emitted verbatim — nothing is lost or
 * restored incorrectly. Complete tokens are protected ranges.
 */
export function findRedactionFragment(text: string): number {
  const complete = [...text.matchAll(PLACEHOLDER_TOKEN_PATTERN)].map(
    (match) => [match.index ?? 0, (match.index ?? 0) + match[0].length] as const,
  );
  const insideCompleteToken = (index: number): boolean =>
    complete.some(([start, end]) => index >= start && index < end);

  const fragment = new RegExp(`<(?:${PLACEHOLDER_PREFIX_UNION})(?:_\\d*)?(?![A-Z0-9_>])`, 'g');
  for (const match of text.matchAll(fragment)) {
    const index = match.index ?? 0;
    if (!insideCompleteToken(index)) return index;
  }

  // A split at the opening angle or first label letter is only provably a
  // fragment when it ends the text; wait for the resuming bytes.
  if (text.endsWith('<')) {
    const index = text.length - 1;
    if (!insideCompleteToken(index)) return index;
  }
  for (const label of PLACEHOLDER_LABELS) {
    const oneLetter = `<${label.slice(0, 1)}`;
    if (text.endsWith(oneLetter)) {
      const index = text.length - oneLetter.length;
      if (!insideCompleteToken(index)) return index;
    }
  }
  return -1;
}

/**
 * Chunk-wise restore for a contiguous text stream with a token-aware carry, so
 * a redaction token split across two chunks is reassembled before lookup.
 *
 * Framed wire protocols (SSE events) must not use this directly: a token split
 * across events sits between JSON wrappers, which a byte-level carry cannot
 * cross without corrupting the frame. Those paths use event-level buffering.
 */
export class RedactionRestoreStream {
  private carry = '';

  constructor(private readonly tokens: RedactionTokens) {}

  transform(chunkText: string): string {
    const combined = this.carry + chunkText;
    const fragmentAt = findRedactionFragment(combined);
    if (fragmentAt >= 0) {
      // Carry the fragment and everything after it verbatim; the resuming
      // chunk may close the token, and suffix bytes must never be dropped.
      this.carry = combined.slice(fragmentAt);
      return this.tokens.restore(combined.slice(0, fragmentAt));
    }
    this.carry = '';
    return this.tokens.restore(combined);
  }

  flush(): string {
    const pending = this.carry;
    this.carry = '';
    // A dangling fragment is not a complete token and must be delivered as-is.
    return pending ? this.tokens.restore(pending) : '';
  }
}

/** Detects a redaction token fragment that does not close inside its text. */
export function hasDanglingRedactionToken(text: string): boolean {
  return findRedactionFragment(text) >= 0;
}
