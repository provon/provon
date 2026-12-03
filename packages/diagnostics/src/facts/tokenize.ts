/**
 * Morphology-aware tokenizer.
 *
 * Unlike an ASCII `[a-z0-9]+` scan, a token here is a run of letters/digits that
 * may contain internal hyphen or underscore joins ("T-shirt", "pick-up",
 * "user_id"). A hyphenated compound is a real lexical unit — a product size, a
 * SKU, an identifier; splitting at the hyphen turns "T-shirt" into "T" and
 * breaks entity matching. Each token also exposes its constituent parts so
 * callers can normalize across textual variants ("T-shirt" / "T shirt" /
 * "tshirt") without losing the compound form.
 *
 * The character classes are Unicode (`\p{L}\p{N}`), not ASCII, so accented and
 * CJK words are preserved.
 */

export interface MorphToken {
  /** Lowercased text form with internal hyphen/underscore kept ("t-shirt"). */
  text: string;
  /** Constituent alphanumeric parts with separators removed (["t","shirt"]). */
  parts: string[];
  /** Parts concatenated with no separator ("tshirt"). */
  compact: string;
  /** Parts joined by a single space ("t shirt"). */
  spaced: string;
  /** True when the text contains an internal hyphen/underscore. */
  compound: boolean;
}

const TOKEN_PATTERN = /[\p{L}\p{N}]+(?:[-_][\p{L}\p{N}]+)*/gu;
const SEPARATOR_PATTERN = /[-_]/g;

export function morphTokens(text: string): MorphToken[] {
  const matches = text.toLocaleLowerCase().match(TOKEN_PATTERN) ?? [];
  return matches.map(toMorphToken);
}

function toMorphToken(text: string): MorphToken {
  const parts = text.split(SEPARATOR_PATTERN).filter(Boolean);
  return {
    text,
    parts,
    compact: parts.join(''),
    spaced: parts.join(' '),
    compound: parts.length > 1,
  };
}

/** Lowercased text word-forms; hyphen/underscore compounds stay whole. */
export function words(text: string): string[] {
  return morphTokens(text).map((token) => token.text);
}

/** Alphanumeric parts flattened across compounds (the legacy word-scan shape). */
export function wordParts(text: string): string[] {
  return morphTokens(text).flatMap((token) => token.parts);
}

/**
 * Remove inline Markdown emphasis/code markers (**bold**, __bold__, *italic*,
 * `code`) while keeping the wrapped text. LLM answers routinely bold the value
 * in a filter phrase ("for the color **red**"); without this, the markers sit
 * where a value is expected and defeat predicate extraction. List bullets and
 * underscores inside identifiers are intentionally left alone.
 */
export function stripMarkdownEmphasis(text: string): string {
  return text
    .replace(/\*\*([^*\n]+?)\*\*/g, '$1')
    .replace(/__([^_\n]+?)__/g, '$1')
    .replace(/`([^`\n]+?)`/g, '$1')
    .replace(/(^|[\s(])\*([^*\n]+?)\*(?=[\s).,;:!?]|$)/g, '$1$2');
}
