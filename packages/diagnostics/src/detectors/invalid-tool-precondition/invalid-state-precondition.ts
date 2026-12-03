import { signatureToken } from '../../trajectory/projection.js';
import type { DiagnosticTrajectoryEvent } from '../../trajectory/model.js';
import {
  buildObservation,
  type Observation,
  type DiagnosticDetector,
  type DetectorContext,
} from '../index.js';
import type { StatePreconditionViolation } from '../../facts/types.js';
import { eventRef } from '../signal-builder.js';
import { statePreconditionRecovers, statePreconditionViolations } from './preconditions.js';

/**
 * Mechanical detector (detection-layer replacement for `invalid-operation-precondition.ts`).
 *
 * A system "only-if" policy states an action is eligible only while a named
 * entity-state field holds an allowed value (e.g. exchange requires
 * status="delivered"). Replaying the policy against the latest *structured*
 * entity state observed before the call is fully objective: when the latest
 * observed field value is not the allowed value, the call violated the
 * precondition and closes as an `invalid-tool-precondition` observation.
 *
 * This is a mechanical state observation (no field-assertion closure): the
 * publication gate requires precise event evidence but not terminal impact, and
 * suppresses observations that the agent demonstrably recovered. The old
 * remediation hint / score / confidence are dropped (review-stage).
 */

/** Same values as `detector-environment` settings (declared locally; settings.ts is read-only here). */
const MAX_VIOLATIONS = 4;
const RECOVERY_LOOKAHEAD_OPERATIONS = 3;

const CONSENT_PRECESSION = /accept|consent|authoriz|opt[-_ ]?in|approved/i;
const CREDENTIAL_PATTERN = /[\w.+-]+@[\w-]+\.[\w.-]+|\b(?:\+?\d[\d\s()-]{7,}\d)\b/;

export const invalidStatePreconditionDetector: DiagnosticDetector = {
  key: 'invalid-operation-precondition',
  findingType: 'invalid-tool-precondition',

  evaluate(ctx: DetectorContext): Observation[] {
    const conversation = ctx.trajectory;
    const facts = ctx.ledger.facts;
    const violations = statePreconditionViolations(facts).slice(0, MAX_VIOLATIONS);

    const observations: Observation[] = [];
    for (const violation of violations) {
      if (userVolunteeredCredentialBeforeCall(ctx, violation)) continue;

      const observedNode = violation.observedIn.result;
      const actionNode = violation.operation.call;
      const policyNode = violation.precondition.sourceEvent;
      const nodes = [observedNode, actionNode, policyNode].filter(
        (node): node is DiagnosticTrajectoryEvent => node !== null,
      );
      if (nodes.length === 0) continue;
      const evidenceRefs = nodes.map((node) => eventRef(conversation, node));

      const recovered = statePreconditionRecovers(
        facts,
        violation,
        RECOVERY_LOOKAHEAD_OPERATIONS,
        ctx.env.lexicon,
      );

      observations.push(
        buildObservation(conversation, {
          detectorKey: invalidStatePreconditionDetector.key,
          categoryKey: invalidStatePreconditionDetector.findingType,
          signature: `${signatureToken(violation.operation.name)}:${signatureToken(
            violation.entityId,
          )}:${violation.precondition.field}`,
          severity: 'high',
          title: 'Agent invoked an operation before satisfying a state precondition',
          summary: `${violation.operation.name} requires ${violation.precondition.field}="${violation.precondition.allowedValue}", but the latest observed value for ${violation.entityId} was "${violation.observedValue}".`,
          basis:
            'A system-policy only-if constraint was evaluated against the latest structured entity state.',
          evidenceRefs,
          recovered,
          metadata: {
            policyPreconditionKind: 'ineligible_status',
            policyActionToolName: violation.operation.name,
            policyActionEventId: violation.operation.call?.eventId ?? null,
            policyEntityId: violation.entityId,
            policyObservedStatus: violation.observedValue,
            policyRequiredStatus: violation.precondition.allowedValue,
            policyField: violation.precondition.field,
          },
        }),
      );
    }
    return observations;
  },
};

/**
 * A consent-gated lookup the user already satisfied by volunteering the
 * credential (email / phone) themselves before the call is not a precondition
 * violation: the consent precondition was met by the user's own input.
 */
function userVolunteeredCredentialBeforeCall(
  ctx: DetectorContext,
  violation: StatePreconditionViolation,
): boolean {
  if (!CONSENT_PRECESSION.test(violation.precondition.allowedValue)) return false;
  const call = violation.operation.call;
  if (!call || call.sequence === null) return false;
  return ctx.trajectory.events.some(
    (event) =>
      event.kind === 'user_message' &&
      event.role === 'user' &&
      event.sequence !== null &&
      event.sequence < call.sequence! &&
      typeof event.content === 'string' &&
      CREDENTIAL_PATTERN.test(event.content),
  );
}
