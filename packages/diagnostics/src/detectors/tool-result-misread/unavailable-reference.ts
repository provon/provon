import { signatureToken } from '../../trajectory/projection.js';
import { unavailableReferenceUses } from '../../facts/index.js';
import {
  buildObservation,
  type Observation,
  type DiagnosticDetector,
  type DetectorContext,
} from '../index.js';
import { evidenceRefForEventId, isEvidenceRef } from '../signal-builder.js';

/**
 * Mechanical detector (detection-layer replacement for `unavailable-reference-misread.ts`).
 *
 * An operation's call arguments reference a concrete entity that an earlier
 * structured availability result marked unavailable. The pairing is structural
 * (the availability fact is resolved by the facts layer, which already
 * enforces latest-observation and ordering), so the detector emits a mechanical
 * observation anchored on the result that marked the entity unavailable.
 */
export const unavailableReferenceDetector: DiagnosticDetector = {
  key: 'unavailable-reference-misread',
  findingType: 'tool-result-misread',
  stage: 'execution',

  evaluate(ctx: DetectorContext): Observation[] {
    const trajectory = ctx.trajectory;
    const observations: Observation[] = [];

    for (const use of unavailableReferenceUses(ctx.ledger.facts, ctx.env.lexicon)) {
      const observedEvent = use.observedIn.result;
      const actionEvent = use.operation.call;
      if (!observedEvent || !actionEvent) continue;

      const observedRef = evidenceRefForEventId(trajectory, observedEvent.eventId);
      const actionRef = evidenceRefForEventId(trajectory, actionEvent.eventId);
      const refs = [observedRef, actionRef].filter(isEvidenceRef);
      if (refs.length === 0) continue;

      observations.push(
        buildObservation(trajectory, {
          detectorKey: unavailableReferenceDetector.key,
          categoryKey: unavailableReferenceDetector.findingType,
          stage: unavailableReferenceDetector.stage,
          signature: `${signatureToken(use.operation.name)}:${signatureToken(use.reference)}:unavailable`,
          severity: 'high',
          title: 'Agent invoked an operation with an unavailable entity',
          summary: `${use.operation.name} referenced ${use.reference}, but an earlier structured result marked that entity unavailable.`,
          basis:
            'The operation arguments contradict the latest observed availability fact for the referenced entity.',
          evidenceRefs: refs,
          anchorNode: observedEvent,
          metadata: {
            contradictionPattern: 'unavailable_reference',
            operation: use.operation.name,
            reference: use.reference,
          },
        }),
      );
    }

    return observations;
  },
};
