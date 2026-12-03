import type { ConversationFacts, ToolOperationFact } from './types.js';

/**
 * Source-agnostic answer-grounding facts.
 *
 * This layer replays individual claims from the final answer against observed
 * tool results instead of relying on lexical coverage. It currently covers the
 * strong, mechanical case of a *negated field-existence claim*: the answer
 * asserts an entity has no such field, while a tool result for that same entity
 * shows the field present and non-empty.
 *
 * Purely objective: it parses claims and observed values, emits no review
 * concept, and makes no publish decision.
 */

export interface FieldExistenceClaim {
  sentence: string;
  entityId: string;
  /** Field-name tokens excluding identifier tokens (e.g. "tracking number" -> ["tracking"]). */
  fieldCoreTokens: string[];
  /** Whether the claim names an identifier concept (number / id / code). */
  hasIdentifierConcept: boolean;
}

export interface FieldExistenceContradiction {
  claim: FieldExistenceClaim;
  operation: ToolOperationFact;
  fieldPath: string[];
  observedValue: unknown;
}

export interface AnswerGroundingFacts {
  fieldExistenceContradictions: FieldExistenceContradiction[];
}

const NEG_FIELD =
  /(?:does\s*n[o']t\s+have|doesn'?t\s+have|has\s+no|there\s+is\s+no|no\s+|lacks?|missing)\s*(?:a\s+|an\s+|any\s+)?([a-z][a-z\s]{2,30}?)(?:\s+for\b|[\s.,!]|because|$)/i;
const ID_IN_CLAIM = /#?[A-Z][A-Z0-9]{2,}(?:[-_][A-Z0-9]+)*/;
const IDENTIFIER_TOKENS = new Set(['number', 'id', 'no', 'identifier', 'code']);
const STOP_FIELDS = new Set([
  'it',
  'them',
  'this',
  'that',
  'one',
  'anything',
  'any',
  'detail',
  'details',
]);

function fieldClaim(sentence: string): FieldExistenceClaim | null {
  if (!/(?:does\s*n[o']t|\bno\b|lack|missing)/i.test(sentence)) return null;
  const match = NEG_FIELD.exec(sentence);
  if (!match) return null;

  const phraseTokens = (match[1] ?? '')
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter(
      (token) => token && token !== 'a' && token !== 'an' && token !== 'the' && token !== 'any',
    );
  if (phraseTokens.length === 0 || phraseTokens.some((token) => STOP_FIELDS.has(token)))
    return null;

  const idMatch = ID_IN_CLAIM.exec(sentence);
  if (!idMatch) return null;

  const fieldCoreTokens = phraseTokens.filter((token) => !IDENTIFIER_TOKENS.has(token));
  const hasIdentifierConcept = phraseTokens.some((token) => IDENTIFIER_TOKENS.has(token));
  return {
    sentence: sentence.trim(),
    entityId: idMatch[0].replace(/^#/, ''),
    fieldCoreTokens,
    hasIdentifierConcept,
  };
}

function isPresent(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (Array.isArray(value) || typeof value === 'string') return value.length > 0;
  if (typeof value === 'object') return Object.keys(value as object).length > 0;
  return true;
}

interface Leaf {
  path: string[];
  value: unknown;
}

function collectLeaves(value: unknown, path: string[], out: Leaf[]): void {
  if (Array.isArray(value)) {
    for (const item of value) collectLeaves(item, path, out);
  } else if (value !== null && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) collectLeaves(child, [...path, key], out);
  } else {
    out.push({ path, value });
  }
}

function pathTokens(path: string[]): Set<string> {
  const tokens = new Set<string>();
  for (const segment of path) {
    for (const token of segment.toLowerCase().split(/[^a-z0-9]+/)) {
      if (token) tokens.add(token);
    }
  }
  return tokens;
}

function valueMentionsId(value: unknown, id: string): boolean {
  if (typeof value === 'string') return value === id || value === `#${id}`;
  if (Array.isArray(value)) return value.some((item) => valueMentionsId(item, id));
  if (value !== null && typeof value === 'object') {
    return Object.values(value).some((item) => valueMentionsId(item, id));
  }
  return false;
}

/** Extract answer-grounding contradictions from operations and the final answer. */
export function extractAnswerGrounding(input: {
  facts: ConversationFacts;
  finalAnswer: string;
}): AnswerGroundingFacts {
  const { facts, finalAnswer } = input;
  const contradictions: FieldExistenceContradiction[] = [];

  for (const rawSentence of finalAnswer.split(/(?<=[.!?。！？])\s+/)) {
    const sentence = rawSentence.trim();
    const claim = fieldClaim(sentence);
    if (!claim) continue;

    for (const operation of facts.operations) {
      const value = operation.value;
      if (value === null || value === undefined || typeof value !== 'object') continue;
      if (!valueMentionsId(value, claim.entityId)) continue;

      const leaves: Leaf[] = [];
      collectLeaves(value, [], leaves);
      let matched: Leaf | null = null;
      for (const leaf of leaves) {
        if (!isPresent(leaf.value)) continue;
        const tokens = pathTokens(leaf.path);
        const coreOk = claim.fieldCoreTokens.every((token) => tokens.has(token));
        if (!coreOk) continue;
        const identifierOk =
          !claim.hasIdentifierConcept || [...tokens].some((token) => IDENTIFIER_TOKENS.has(token));
        if (!identifierOk) continue;
        matched = leaf;
        break;
      }
      if (matched) {
        contradictions.push({
          claim,
          operation,
          fieldPath: matched.path,
          observedValue: matched.value,
        });
        break;
      }
    }
  }

  return { fieldExistenceContradictions: contradictions };
}
