import { normalizedText } from '../../trajectory/projection.js';
import { extractAnswerGrounding } from '../../facts/answer-grounding.js';
import {
  buildObservation,
  type Observation,
  type DiagnosticDetector,
  type DetectorContext,
} from '../index.js';
import { eventRef } from '../signal-builder.js';

/**
 * Mechanical detector (detection-layer replacement for `field-existence-contradiction.ts`).
 *
 * The final answer asserts an entity has no such field, while a tool result for
 * the same entity shows the field present and non-empty. Replaying the claim
 * against the observed structured result is fully structural, so it closes as a
 * `tool-result-misread` observation. The old repair hint is dropped (review-stage).
 */
export const fieldExistenceDetector: DiagnosticDetector = {
  key: 'field-existence-contradiction',
  findingType: 'tool-result-misread',
  stage: 'verification',

  evaluate(ctx: DetectorContext): Observation[] {
    const trajectory = ctx.trajectory;
    const finalAnswer = normalizedText(trajectory.finalAnswer);
    if (!finalAnswer) return [];

    const grounding = extractAnswerGrounding({ facts: ctx.ledger.facts, finalAnswer });
    const finalNode = trajectory.events.find((event) => event.isFinalAnswer);

    return grounding.fieldExistenceContradictions.map((contradiction) =>
      buildObservation(trajectory, {
        detectorKey: fieldExistenceDetector.key,
        categoryKey: fieldExistenceDetector.findingType,
        stage: fieldExistenceDetector.stage,
        signature: `field-existence:${contradiction.claim.entityId}:${contradiction.fieldPath.join('-')}`,
        severity: 'high',
        title: 'Answer claims a field is absent though the tool result contains it',
        summary: `The answer states ${contradiction.claim.entityId} has no such field, yet the tool result shows ${contradiction.fieldPath.join(
          '.',
        )} = ${JSON.stringify(contradiction.observedValue).slice(0, 60)}.`,
        basis:
          'A negated field-existence claim is directly contradicted by the observed tool result for the same entity.',
        evidenceRefs: finalNode ? [eventRef(trajectory, finalNode)] : [],
        anchorNode: finalNode ?? null,
        metadata: {
          groundingKind: 'field_existence_contradiction',
          entityId: contradiction.claim.entityId,
          fieldPath: contradiction.fieldPath,
        },
      }),
    );
  },
};
