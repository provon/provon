import { signatureToken } from '../../trajectory/projection.js';
import {
  buildObservation,
  type Observation,
  type DiagnosticDetector,
  type DetectorContext,
} from '../index.js';
import { eventRef, participantName } from '../signal-builder.js';
import { isSubagentInvocationSpan } from '../../trajectory/event-roles.js';
import { resolveSubagentResponse } from '../../trajectory/delegation/response-resolution.js';
import { assessRecovery } from '../../trajectory/recovery.js';

/**
 * Mechanical detector (detection-layer replacement for the *handoff outcome* tier of
 * `unfulfilled-handoff.ts`).
 *
 * Closes ONLY the explicit, structurally-observable handoff state chain:
 *
 *   an `invoke_agent` delegation span
 *     ──(structured invocationId / span / participant linkage)──▶
 *       a resolved subagent response whose STRUCTURED `status === 'error'`.
 *
 * That is the one objective chain the baseline confirmed as a `capability-
 * mismatch`: the delegated subagent came back with an explicit, structured
 * failure. Everything else the old detector covered — a subagent that never
 * produced a captured reply ("unfulfilled" / "did not return the result
 * requested"), an ambiguous multi-invocation attribution, and a reply that
 * merely *self-reports* failure in prose — cannot be closed from structured
 * fields, so this detector deliberately does NOT touch it; those shapes downgrade
 * to neutral cues in `handoff-result.ts`.
 *
 * Recovery is assessed WITHOUT a lexicon: only a later node whose structured
 * status is `ok` counts as a recovery, so a prose "I'll retry" never masks a
 * real delegated failure. The `suppressIfRecovered` publication gate then drops
 * the recovered observation.
 */
export const delegatedResponseFailedDetector: DiagnosticDetector = {
  key: 'delegated-response-failed',
  findingType: 'capability-mismatch',

  evaluate(ctx: DetectorContext): Observation[] {
    const trajectory = ctx.trajectory;
    const events = trajectory.events;
    const invokeEvents = events.filter((event) => isSubagentInvocationSpan(event));

    const invokeCountByTarget = new Map<string, number>();
    for (const invoke of invokeEvents) {
      const target = participantName(invoke);
      if (target) {
        invokeCountByTarget.set(target, (invokeCountByTarget.get(target) ?? 0) + 1);
      }
    }

    // One closed observation per delegation target (the old detector merged
    // repeated failed attempts on the same participant into one finding).
    const failedByTarget = new Map<
      string,
      {
        invoke: (typeof invokeEvents)[number];
        response: (typeof invokeEvents)[number];
        count: number;
      }
    >();

    for (const invoke of invokeEvents) {
      const target = participantName(invoke);
      if (!target) continue;
      // The invocation span itself erroring is a different chain; we close only
      // the "delegate replied with a structured failure" objective fact here.
      if (invoke.status === 'error') continue;

      const resolution = resolveSubagentResponse(
        events,
        invoke,
        target,
        invokeCountByTarget.get(target) ?? 1,
      );
      if (resolution.kind !== 'resolved') continue;

      const response = resolution.event;
      // Closure gate: ONLY a structured error status. A reply that merely
      // self-describes as a failure in prose is review territory (cue).
      if (response.status !== 'error') continue;

      const existing = failedByTarget.get(target);
      if (existing) {
        existing.count += 1;
      } else {
        failedByTarget.set(target, { invoke, response, count: 1 });
      }
    }

    const observations: Observation[] = [];
    for (const [target, { invoke, response, count }] of failedByTarget) {
      // No lexicon: a later node must carry structured status === 'ok' to count
      // as recovery; an unknown-status follow-up never does.
      const recovered = assessRecovery(response, { trajectory }).recovered;

      observations.push(
        buildObservation(trajectory, {
          detectorKey: delegatedResponseFailedDetector.key,
          categoryKey: delegatedResponseFailedDetector.findingType,
          signature: `delegated-response-failed:${signatureToken(target)}`,
          severity: 'high',
          title: 'Handoff to a subagent returned a failed response',
          summary: 'The delegated subagent responded with an explicit failure.',
          basis:
            `The subagent handoff resolved to failed (response_failed) across ` +
            `${count} attempt(s) to ${target}.\n\n` +
            'Inspect the handoff instruction and the target agent response before ' +
            'treating later finalization as reliable.',
          evidenceRefs: [eventRef(trajectory, invoke), eventRef(trajectory, response)],
          anchorNode: invoke,
          observedParticipant: target,
          recovered,
          metadata: {
            handoffState: 'response_failed',
            delegatedTo: target,
            invokeEventId: invoke.eventId,
            delegateResponseEventId: response.eventId,
          },
        }),
      );
    }

    return observations;
  },
};
