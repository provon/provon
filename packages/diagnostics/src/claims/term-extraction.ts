/**
 * Key-term extraction for claim-evidence linking.
 *
 * `claimKeyTerms` extracts high-specificity text forms (URLs, ticket IDs,
 * numbers, capitalised identifiers) from a claim so detectors can check whether
 * those terms appear in evidence nodes. It was previously duplicated in
 * tool-result-misread and negative-tool-result-ignored.
 *
 * Stopword filtering consumes the compiled `claimStopwords` lexicon table
 * rather than an inlined constant, so the vocabulary of "too generic to be a
 * key term" is configurable per deployment and lives in one place (the lexicon
 * table is a superset of the old inlined set).
 */

import type { CompiledLexicon } from '../lexicon/types.js';
import { buildIdentifierRe, freshUrlRe } from './reference-syntax.js';

const CLAIM_TERM_RE =
  /https?:\/\/\S+|[A-Z]{2,}-[0-9]+|\b\d{2,}(?:\.\d+)?\b|\b[A-Z][A-Za-z0-9_-]{2,}\b/g;

const MAX_TERMS = 12;

/** Minimum length for a bare capitalised word to count as specific on its own. */
const MIN_SPECIFIC_WORD_LENGTH = 6;

/**
 * Extract high-specificity key terms from a claim string.
 *
 * Returns deduplicated terms (trailing punctuation stripped), dropping any that
 * match the `claimStopwords` lexicon table, capped at MAX_TERMS. The compiled
 * cue is a `\bWord\b` alternation matched case-insensitively, so "Config" and
 * "config" are both filtered.
 */
export function claimKeyTerms(value: string, lexicon: CompiledLexicon): string[] {
  const matches = value.match(CLAIM_TERM_RE) ?? [];
  return [
    ...new Set(
      matches
        .map((term) => term.replace(/[.,;:!?)]$/, ''))
        .filter((term) => !lexicon.matches('claimStopwords', term)),
    ),
  ].slice(0, MAX_TERMS);
}

/**
 * Whether a key term is specific enough to carry claim-evidence linkage on its
 * own merits.
 *
 * `claimKeyTerms` deliberately over-collects: its `\b[A-Z][A-Za-z0-9_-]{2,}\b`
 * branch matches any capitalised word, so ordinary sentence-initial prose
 * ("Applied", "Patch", "Done") becomes a "key term" and two such words are
 * enough to fabricate an overlap between unrelated text. A term is treated as
 * specific when it is a number, carries a digit / hyphen / underscore, or is at
 * least {@link MIN_SPECIFIC_WORD_LENGTH} characters long.
 */
export function isSpecificTerm(term: string): boolean {
  if (/\d/.test(term)) return true;
  if (/[-_]/.test(term)) return true;
  return term.length >= MIN_SPECIFIC_WORD_LENGTH;
}

/**
 * Whether a term is a *strong* identifier reference: a ticket-style id
 * (`PROV-123`) or a URL. Such a term names one concrete entity, so a single
 * occurrence already ties a claim to a tool result — unlike a common word
 * appearing in both sides, which does not.
 */
export function isStrongIdentifierTerm(term: string): boolean {
  return buildIdentifierRe({ flags: 'i' }).test(term) || freshUrlRe().test(term);
}

/**
 * Whether a term names a model/version-style object: a letter run fused with
 * two or more digits (`X100`, `M50`), in either order. Unlike
 * {@link isStrongIdentifierTerm} (ticket ids / URLs), this captures the
 * product-model shape that names a concrete deliverable without a hyphen
 * prefix; the two-digit floor keeps common short codes (`mp3`, `4k`) out.
 */
export function isModelIdentifierTerm(term: string): boolean {
  return /[A-Za-z]+[0-9]{2,}/.test(term) || /[0-9]{2,}[A-Za-z]+/.test(term);
}

/**
 * Whether an extracted text form is too low-specificity to carry
 * deterministic grounding on its own.
 *
 * Two-letter all-caps abbreviations (`IT`, `OK`, `AI`) read as ordinary prose
 * tokens, and bare `x.y` decimals (`0.8`, `2.5`) occur as run-of-the-mill
 * numbers throughout evidence, so matching on them fabricates overlap between
 * unrelated text. Genuine version references still count as specific: a
 * `v`-prefix, three components, or a pre-release/build suffix distinguishes
 * `v1.2`, `1.2.3`, and `2.0.0-rc.1` from a passing decimal.
 */
export function isLowSpecificityGroundingTerm(term: string): boolean {
  if (/^[A-Z]{2}$/.test(term)) return true;
  if (/^\d+\.\d+$/.test(term)) return true;
  return false;
}
