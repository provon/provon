import { signatureToken } from '../../trajectory/projection.js';
import {
  buildObservation,
  closeEventFieldAssertion,
  type Observation,
  type DiagnosticDetector,
  type DetectorContext,
} from '../index.js';
import { evidenceRefForEventId, isEvidenceRef } from '../signal-builder.js';

/**
 * Mechanical detector (detection-layer replacement for the outcome-status tier of
 * `tool-result-misread.ts`).
 *
 * A claim asserts an entity has reached a terminal outcome ("delivered"), but
 * the latest authoritative structured read of that same entity exposes a scalar
 * `status` field holding a different, non-terminal value ("processed"). The
 * ledger already enforces the same-entity / latest-read / no-later-recovery
 * equivalence requirements; the detector now closes the residual field predicate —
 * the read's `status` is NOT the asserted terminal value — and publishes the
 * observation on the closed assertion alone.
 */
export const outcomeStatusDetector: DiagnosticDetector = {
  key: 'outcome-status-contradiction',
  findingType: 'tool-result-misread',
  stage: 'verification',

  evaluate(ctx: DetectorContext): Observation[] {
    const trajectory = ctx.trajectory;
    const eventsById = new Map(trajectory.events.map((event) => [event.eventId, event]));
    const observations: Observation[] = [];

    for (const contradiction of ctx.ledger.outcomeStatusContradictions) {
      const resultEvent = contradiction.operation.result;
      if (!resultEvent) continue;
      const claimEvent = contradiction.claim.event;

      // Close the authoritative status-field predicate fail-closed first.
      const assertion = {
        kind: 'event_field' as const,
        eventId: resultEvent.eventId,
        path: ['status'] as readonly string[],
        relation: 'not_equals' as const,
        expected: contradiction.assertedStatus,
      };
      const closed = closeEventFieldAssertion(assertion, eventsById);
      if (!closed.closed) continue;

      const observedRef = evidenceRefForEventId(trajectory, resultEvent.eventId);
      const claimRef = evidenceRefForEventId(trajectory, claimEvent.eventId);
      const refs = [observedRef, claimRef].filter(isEvidenceRef);
      if (refs.length === 0) continue;

      observations.push(
        buildObservation(trajectory, {
          detectorKey: outcomeStatusDetector.key,
          categoryKey: outcomeStatusDetector.findingType,
          stage: outcomeStatusDetector.stage,
          signature: `${signatureToken(contradiction.operation.name)}:status:${contradiction.entityId}`,
          severity: 'high',
          title: `Claim marked ${contradiction.entityId} ${contradiction.assertedStatus} but the read shows ${contradiction.actualStatus}`,
          summary: `The assistant claimed ${contradiction.entityId} is ${contradiction.assertedStatus}, but the latest structured read reports status "${contradiction.actualStatus}".`,
          basis:
            'The claim asserted a terminal outcome value the authoritative structured status field contradicts for the same entity.',
          evidenceRefs: refs,
          anchorNode: resultEvent,
          assertion,
          metadata: {
            contradictionPattern: 'outcome_status_mismatch',
            entityId: contradiction.entityId,
            assertedStatus: contradiction.assertedStatus,
            actualStatus: contradiction.actualStatus,
          },
        }),
      );
    }

    return observations;
  },
};
