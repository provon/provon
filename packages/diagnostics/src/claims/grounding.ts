import type { DiagnosticTrajectoryEvent, DiagnosticEvidenceRef } from '../trajectory/model.js';
import { dedupeEvidenceRefs } from '../trajectory/projection.js';
import { URL_RE, buildIdentifierRe } from './reference-syntax.js';
import { isLowSpecificityGroundingTerm } from './term-extraction.js';

/**
 * The outcome of a successful deterministic grounding: the evidence that
 * supports a claim plus a coverage-derived confidence. A `null` return means
 * "no deterministic support found", which callers must treat as *unknown*
 * (the claim may still be grounded in paraphrased evidence), never as
 * "unsupported".
 */
export interface GroundingResult {
  claim: string;
  supportingEvidence: DiagnosticEvidenceRef[];
  confidence: number; // 0..1
  rationale: string;
}

const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
// Ticket / issue identifier (AB-123). Uses the same identifier factory as
// invention-of-new-information; grounding uses the permissive `-\d+` family.
const TICKET_ID_RE = buildIdentifierRe();
const VERSION_RE = /\bv?\d+\.\d+(?:\.\d+)?(?:[-+.]?[a-zA-Z0-9]+)*\b/g;
const QUOTED_STRING_RE = /["']([^"']{2,})["']/g;
const FILE_PATH_RE = /(?:\.{1,2}\/|[a-zA-Z0-9_-]+\/)[a-zA-Z0-9_.\\/-]*\.[a-zA-Z0-9]{1,10}/g;
const ACRONYM_RE = /\b[A-Z]{2,}(?:_[A-Z]+)*\b/g;
const CAMEL_CASE_RE = /\b[a-z]+(?:[A-Z][a-z0-9]*)+\b/g;
const SNAKE_CASE_RE = /\b[a-zA-Z_][a-zA-Z0-9_]*_[a-zA-Z0-9_]+\b/g;

type TermExtractor = (text: string) => IterableIterator<RegExpMatchArray>;

const TERM_EXTRACTORS: readonly TermExtractor[] = [
  (text) => text.matchAll(URL_RE),
  (text) => text.matchAll(UUID_RE),
  (text) => text.matchAll(TICKET_ID_RE),
  (text) => text.matchAll(VERSION_RE),
  (text) => text.matchAll(QUOTED_STRING_RE),
  (text) => text.matchAll(FILE_PATH_RE),
  (text) => text.matchAll(ACRONYM_RE),
  (text) => text.matchAll(CAMEL_CASE_RE),
  (text) => text.matchAll(SNAKE_CASE_RE),
];

export interface DeterministicGroundingOptions {
  /** Fraction of extracted key terms that must appear in evidence. */
  readonly minTermCoverage: number;
}

/**
 * Deterministic provenance check for high-specificity text forms (URLs,
 * identifiers, quoted strings, paths). This is a precision-oriented feature:
 * when it returns null, the claim may still be grounded in paraphrased
 * evidence, so callers must treat "no match" as *unknown*, never as
 * "unsupported". The category remains review-gated, and a failed match is
 * emitted as an review candidate rather than a verdict.
 */
export function groundDeterministically(
  claim: string,
  nodes: DiagnosticTrajectoryEvent[],
  options: DeterministicGroundingOptions = { minTermCoverage: 0.5 },
): GroundingResult | null {
  const terms = extractKeyTerms(claim);
  if (terms.length === 0) return null;

  const nodeTexts = nodes.map((node) => nodeSearchText(node));
  const matchedTerms: string[] = [];
  const supportingNodeIndexes = new Set<number>();

  for (const term of terms) {
    // Boundary-normalized token match: a term counts only when it appears as a
    // standalone token in the (already normalized) evidence text, so `api`
    // cannot ride along inside `rapid` and `src/index.ts` cannot match
    // `src/index.tsx`.
    const pattern = boundedTermPattern(term.normalized);
    let found = false;
    for (let i = 0; i < nodeTexts.length; i++) {
      if (pattern.test(nodeTexts[i]!)) {
        found = true;
        supportingNodeIndexes.add(i);
      }
    }
    if (found) matchedTerms.push(term.display);
  }

  if (matchedTerms.length === 0) return null;

  const coverage = matchedTerms.length / terms.length;
  if (coverage < options.minTermCoverage) return null;

  const supportingEvidence = dedupeEvidenceRefs(
    [...supportingNodeIndexes].flatMap((i) => nodes[i]!.evidenceRefs),
  );

  return {
    claim,
    supportingEvidence,
    confidence: Math.max(0.6, coverage),
    rationale: `Deterministically matched ${matchedTerms.length}/${terms.length} key terms (${matchedTerms.join(', ')}).`,
  };
}

interface KeyTerm {
  normalized: string;
  display: string;
}

function extractKeyTerms(claim: string): KeyTerm[] {
  const seen = new Set<string>();
  const terms: KeyTerm[] = [];

  for (const extractor of TERM_EXTRACTORS) {
    for (const match of extractor(claim)) {
      const raw = match[1] ?? match[0];
      if (!raw) continue;
      const display = raw.replace(/^["']|["']$/g, '');
      const normalized = normalize(display);
      if (normalized.length < 2) continue;
      // Drop text forms that cannot discriminate: two-letter all-caps
      // abbreviations and bare major.minor decimals.
      if (isLowSpecificityGroundingTerm(display)) continue;
      if (seen.has(normalized)) continue;
      seen.add(normalized);
      terms.push({ normalized, display });
    }
  }

  return terms;
}

/**
 * Build the boundary-anchored matcher for one normalized term. The term must
 * sit at text start/end or be flanked by non-alphanumeric characters, so a
 * key term is a token on its own rather than a substring of a longer word.
 */
function boundedTermPattern(normalizedTerm: string): RegExp {
  return new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(normalizedTerm)}(?:$|[^a-z0-9])`);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function nodeSearchText(node: DiagnosticTrajectoryEvent): string {
  const parts: string[] = [];
  if (node.title) parts.push(normalize(node.title));
  if (node.content) parts.push(normalize(node.content));
  if (node.toolName) parts.push(normalize(node.toolName));
  parts.push(...metadataSearchValues(node.metadata));
  return parts.join(' ');
}

function metadataSearchValues(metadata: Record<string, unknown>): string[] {
  const values: string[] = [];
  for (const value of Object.values(metadata)) {
    collectMetadataValues(value, values);
  }
  return values;
}

function collectMetadataValues(value: unknown, out: string[]): void {
  if (value === null || value === undefined) return;
  if (typeof value === 'string') {
    out.push(normalize(value));
    return;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    out.push(String(value));
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectMetadataValues(item, out);
    return;
  }
  if (typeof value === 'object') {
    for (const nested of Object.values(value)) collectMetadataValues(nested, out);
  }
}

function normalize(text: string): string {
  return text.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();
}
