import { signatureToken } from '../../trajectory/projection.js';
import { normalizeCollections, structuredCountContradictions } from '../../facts/index.js';
import type { StructuredCountContradiction } from '../../facts/types.js';
import {
  buildObservation,
  closeCardinalityAssertion,
  type Observation,
  type DiagnosticDetector,
  type DetectorContext,
} from '../index.js';
import { evidenceRefForEventId, isEvidenceRef } from '../signal-builder.js';

/**
 * Mechanical detector (detection-layer replacement for the structured-count tier of
 * `tool-result-misread.ts`).
 *
 * An assistant claim reports N members of a collection, while the most recent
 * structured tool result for that same collection holds M (M !== N). When the
 * observed count can be re-derived deterministically from the structured result
 * — the claim did not select an enumerated subset and did not filter on a field
 * the result cannot expose — the cardinality contradiction CLOSES and a
 * `tool-result-misread` observation is published (the closed assertion routes
 * it past the mechanical gates).
 *
 * When the observed count cannot be re-derived (subsetEnumerated /
 * filterUnresolved) the discrepancy needs model judgment: the detector stays silent
 * on the rule path and only attaches a neutral numeric cue for review. The old
 * repair hint and score/confidence are dropped (review-stage).
 */
export const countContradictionDetector: DiagnosticDetector = {
  key: 'structured-count-contradiction',
  findingType: 'tool-result-misread',
  stage: 'verification',

  evaluate(ctx: DetectorContext): Observation[] {
    const trajectory = ctx.trajectory;
    const observations: Observation[] = [];

    for (const contradiction of structuredCountContradictions(ctx.ledger.facts, ctx.env.lexicon)) {
      const resultEvent = contradiction.operation.result;
      if (!resultEvent) continue;
      const claimEvent = contradiction.claim.event;

      const observedRef = evidenceRefForEventId(trajectory, resultEvent.eventId);
      const claimRef = evidenceRefForEventId(trajectory, claimEvent.eventId);
      const refs = [observedRef, claimRef].filter(isEvidenceRef);
      if (refs.length === 0) continue;

      // The observed count cannot be re-derived from the structured result: the
      // claim selected an enumerated subset or filtered on an unreadable field.
      // Surface nothing; hand the numeric suspicion to review as a neutral cue.
      if (contradiction.subsetEnumerated || contradiction.filterUnresolved) {
        ctx.cue({
          marker: 'unsupported_claim_wording',
          event: claimEvent,
          quote: claimEvent.content ?? null,
          payload: {
            countMismatchSuspicion: true,
            operation: contradiction.operation.name,
            observedCount: contradiction.observedCount,
            claimedCount: contradiction.claimedCount,
            filterUnresolved: contradiction.filterUnresolved,
            subsetEnumerated: contradiction.subsetEnumerated,
          },
        });
        continue;
      }

      const closed = resolveClosedCardinality(contradiction);
      if (!closed) continue;

      observations.push(
        buildObservation(trajectory, {
          detectorKey: countContradictionDetector.key,
          categoryKey: countContradictionDetector.findingType,
          stage: countContradictionDetector.stage,
          signature: `${signatureToken(contradiction.operation.name)}:count`,
          severity: 'high',
          title: `Agent reported a count that contradicts ${contradiction.operation.name}`,
          summary: `The structured result contains ${contradiction.observedCount} matching entries, but the assistant reported ${contradiction.claimedCount}.`,
          basis:
            'A numeric claim is checked directly against the cardinality of the structured tool result it describes.',
          evidenceRefs: refs,
          anchorNode: resultEvent,
          assertion: {
            kind: 'cardinality',
            eventIds: [resultEvent.eventId],
            expected: contradiction.observedCount,
            memberFilter: contradiction.actualMemberFilter
              ? {
                  field: String(contradiction.actualMemberFilter.field),
                  equals: contradiction.actualMemberFilter.equals,
                }
              : null,
          },
          metadata: {
            contradictionPattern: 'structured_count_mismatch',
            operation: contradiction.operation.name,
            observedCount: contradiction.observedCount,
            claimedCount: contradiction.claimedCount,
            actualCollectionPath: contradiction.actualCollectionPath,
          },
        }),
      );
    }

    return observations;
  },
};

/**
 * Re-derive the observed cardinality from the structured result and close it.
 * Returns false when the container cannot be located or the recomputed count
 * disagrees with the detector's observed count (never emit an unclosable
 * assertion). Ported from the legacy `buildCountProof`.
 */
function resolveClosedCardinality(contradiction: StructuredCountContradiction): boolean {
  const collections = normalizeCollections(contradiction.operation.value);
  if (collections.length === 0) return false;
  const direct = collections.find(
    (collection) => collection.path.join('.') === contradiction.actualCollectionPath,
  );
  if (!direct) return false;

  const members = direct.members.map((member) => member.record);
  const closed = closeCardinalityAssertion(
    {
      kind: 'cardinality',
      eventIds: [
        contradiction.operation.result?.eventId ??
          contradiction.operation.call?.eventId ??
          contradiction.operation.key,
      ],
      expected: contradiction.observedCount,
      memberFilter: contradiction.actualMemberFilter
        ? {
            field: String(contradiction.actualMemberFilter.field),
            equals: contradiction.actualMemberFilter.equals,
          }
        : null,
    },
    members,
  );
  return closed.closed;
}
