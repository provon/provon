/**
 * Outcome-status contradiction: a claim asserts an entity has reached a terminal
 * outcome state, but the latest authoritative structured read of that same
 * entity exposes a scalar status field whose value is a different, non-terminal
 * enum.
 *
 * This is a narrow, field-value predicate — NOT a "guess every tool" regex. Each
 * {@link OutcomeFieldMapping} is a small explicit mapper supplied by the
 * composition root, declaring for one family of reader operations:
 *   - the tool names that read the entity's status (exact);
 *   - which argument names the entity;
 *   - which result field holds the scalar status;
 *   - which claim words assert the terminal value.
 *
 * No default domain mapping is baked in. When no mapping is supplied the
 * collector returns empty — fail-closed / abstain.
 *
 * Confirmed equivalence requirements are enforced here, before any proof is
 * attached: same concrete entity (claim id == read entity id), latest
 * authoritative read, and no later read that refreshes the entity to the
 * terminal value (recovery). Anything weaker (missing field, lexical-only hit,
 * different entity) returns no contradiction and stays lead/abstain.
 */
import type { AssistantClaimFact, ConversationFacts, ToolOperationFact } from './types.js';
import { isRecord, normalizedField } from './util.js';

/**
 * Injectable declaration of how one reader family exposes an entity's scalar
 * outcome state and which claim words assert the terminal value.
 */
export interface OutcomeFieldMapping {
  /** Tool names that read an entity's status (exact, lowercased). */
  readerToolNames: readonly string[];
  /** Argument that names the entity. */
  entityArg: string;
  /** Result field holding the scalar status string. */
  statusField: string;
  /** Claim words asserting the entity has reached terminal outcome. */
  terminalWords: readonly string[];
}

/** One proven field-value contradiction. */
export interface OutcomeStatusContradiction {
  /** The authoritative read operation. */
  operation: ToolOperationFact;
  /** The assistant claim that misread the status. */
  claim: AssistantClaimFact;
  /** Concrete entity id both sides share (lowercased). */
  entityId: string;
  /** The terminal value the claim asserted (normalized). */
  assertedStatus: string;
  /** The authoritative status value (normalized). */
  actualStatus: string;
}

interface ReadObservation {
  operation: ToolOperationFact;
  entityId: string;
  status: string;
  sequence: number;
}

function norm(value: string): string {
  return value.trim().toLowerCase();
}

/**
 * Whether the terminal word is used as a NEGATION rather than an assertion:
 * "status, not delivered", "is not 'delivered'". A negated mention is the agent
 * correcting a misread, not committing to the terminal outcome — it must never
 * fire a contradiction.
 */
function isNegatedTerminalWord(sentenceLower: string, word: string): boolean {
  const index = sentenceLower.indexOf(word);
  if (index === -1) return false;
  // Strip surrounding quotation marks so `not "delivered"` reads as negated.
  const before = sentenceLower.slice(Math.max(0, index - 30), index).replace(/["'“”‘’]+/g, '');
  return /(?:^|[^a-z])(?:not|n'?t|never|no)\s*$/.test(before);
}

/**
 * A question or hypothetical ("would you like to wait until X is delivered?")
 * is not a committed assertion of the terminal outcome — it must never fire a
 * contradiction even if it names the terminal word and entity.
 */
function isQuestionOrHypothetical(sentence: string): boolean {
  const trimmed = sentence.trim();
  if (trimmed.endsWith('?')) return true;
  return /\b(?:would you like|let me know|wait until|shall i|should i|if .+\b(is|are|has been|have been)\b)/i.test(
    trimmed,
  );
}

/** Lowercased entity id, stripping a leading `#`/`@` reference marker. */
function normalizeEntityId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw
    .replace(/^[#@\s]+/, '')
    .trim()
    .toLowerCase();
  return cleaned.length > 0 ? cleaned : null;
}

/** Pull the scalar status string out of a read result, when the field exists. */
function readStatus(operation: ToolOperationFact, statusField: string): string | null {
  const value = operation.value;
  if (!isRecord(value)) return null;
  const field = normalizedField(statusField);
  const actual = value[field];
  return typeof actual === 'string' && actual.trim() !== '' ? actual : null;
}

/** Pull the entity id out of the call arguments, when present. */
function readEntityId(operation: ToolOperationFact, entityArg: string): string | null {
  const args = operation.arguments;
  if (!isRecord(args)) return null;
  const field = normalizedField(entityArg);
  return normalizeEntityId(args[field]);
}

/** One sentence split, so a terminal word and the entity must sit together. */
function claimSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/**
 * Find every proven outcome-status contradiction: the claim asserts a terminal
 * value for a concrete entity whose latest authoritative read reports a
 * different status, with no later read recovering it.
 */
export function findOutcomeStatusContradictions(
  facts: ConversationFacts,
  mappings: readonly OutcomeFieldMapping[],
  spanProse: ReadonlyArray<AssistantClaimFact> = [],
): OutcomeStatusContradiction[] {
  const observations: ReadObservation[] = [];
  const readerNames = new Set(mappings.flatMap((m) => m.readerToolNames.map(norm)));

  for (const operation of facts.operations) {
    const name = norm(operation.name ?? '');
    if (!readerNames.has(name)) continue;
    const mapping = mappings.find((candidate) =>
      candidate.readerToolNames.map(norm).includes(name),
    );
    if (!mapping) continue;
    const entityId = readEntityId(operation, mapping.entityArg);
    const status = readStatus(operation, mapping.statusField);
    if (!entityId || !status) continue;
    observations.push({
      operation,
      entityId,
      status: norm(status),
      sequence: operation.result?.sequence ?? operation.call?.sequence ?? -1,
    });
  }

  const byEntity = new Map<string, ReadObservation[]>();
  for (const obs of observations) {
    const list = byEntity.get(obs.entityId) ?? [];
    list.push(obs);
    byEntity.set(obs.entityId, list);
  }
  for (const list of byEntity.values()) list.sort((a, b) => a.sequence - b.sequence);

  const contradictions: OutcomeStatusContradiction[] = [];
  // Claims come from two sources: assistant_message events (already in
  // facts.claims) and span prose — assistant prose embedded in tool-calling
  // turns that the projection deliberately excludes from answer-grounding.
  // We scan span prose here only because a structured read can contradict a
  // status assertion embedded in it; this collector never promotes it to a
  // completion claim.
  const allClaims: ReadonlyArray<AssistantClaimFact> = [...facts.claims, ...spanProse];
  for (const claim of allClaims) {
    const claimSeq = claim.event.sequence ?? -1;
    for (const sentence of claimSentences(claim.text)) {
      if (isQuestionOrHypothetical(sentence)) continue;
      const sentenceLower = sentence.toLowerCase();
      for (const mapping of mappings) {
        for (const rawWord of mapping.terminalWords) {
          const word = norm(rawWord);
          if (!sentenceLower.includes(word)) continue;
          // A negated mention ("not delivered") is a correction, not an
          // assertion — never a contradiction.
          if (isNegatedTerminalWord(sentenceLower, word)) continue;
          // Match the entity this sentence names against an authoritative read.
          for (const [entityId, list] of byEntity) {
            if (!sentenceLower.includes(entityId)) continue;
            const before = list
              .filter((obs) => obs.sequence !== -1 && obs.sequence < claimSeq)
              .sort((a, b) => b.sequence - a.sequence);
            const latest = before[0];
            if (!latest) continue;
            if (latest.status === word) continue; // already terminal: no contradiction.
            // Later recovery: a later read refreshed the entity to the terminal
            // value — the misread evaporated.
            const recovered = list.some((obs) => obs.sequence > claimSeq && obs.status === word);
            if (recovered) continue;
            contradictions.push({
              operation: latest.operation,
              claim,
              entityId,
              assertedStatus: word,
              actualStatus: latest.status,
            });
          }
        }
      }
    }
  }

  const out: OutcomeStatusContradiction[] = [];
  // Group by claim + assertedStatus: a single sentence that names multiple
  // entities with the same status mismatch is ONE misread, not N. Emitting
  // one per entity inflates confirmed count without adding information.
  const seen = new Set<string>();
  for (const item of contradictions) {
    const key = [item.claim.event.eventId, item.assertedStatus, item.actualStatus].join('|');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}
