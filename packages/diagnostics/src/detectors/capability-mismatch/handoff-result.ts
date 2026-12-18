import type { Observation, DiagnosticDetector, DetectorContext } from '../index.js';
import { isSubagentInvocationSpan } from '../../trajectory/event-roles.js';
import { resolveSubagentResponse } from '../../trajectory/delegation/response-resolution.js';
import { participantName } from '../signal-builder.js';

/**
 * Cue-only detector for the capability-mismatch family.
 *
 * The old handoff detectors produced a stack of repeated lead observations from
 * shapes that cannot be closed from structured state:
 *
 *  - a subagent that was handed work but whose reply was never captured before
 *    the run ended ("did not return the result requested …", the 26× cross-case
 *    repeating template);
 *  - a delegation whose attribution is ambiguous (several invocations to one
 *    target with no invocationId / span linkage);
 *  - a reply whose outcome cannot be confirmed from structured status fields.
 *
 * None of these is an objectively closed defect — the parent may have absorbed
 * the result through an uninstrumented channel — so the rule-signals profile must NOT
 * publish them. This rule instead pins a cheap, event-anchored NEUTRAL cue on
 * each delegation (and on the unresolved ones), and returns no observations. The
 * review bridge routes the cues under the capability-mismatch lens for the
 * model to adjudicate. No prose success/failure regex is used: the markers are
 * derived purely from the delegation span type and the structured subagent
 * response resolution.
 */
export const handoffResultCueDetector: DiagnosticDetector = {
  key: 'handoff-result-adoption',
  findingType: 'capability-mismatch',
  reviewLens: 'capability-mismatch',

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

    for (const invoke of invokeEvents) {
      const target = participantName(invoke);
      if (!target) continue;

      // Objective marker: a delegation instruction was emitted on this event.
      ctx.cue({
        marker: 'handoff_instruction',
        event: invoke,
        quote: invoke.inputPreview ?? invoke.content ?? null,
        payload: { delegatedTo: target },
      });

      const resolution = resolveSubagentResponse(
        events,
        invoke,
        target,
        invokeCountByTarget.get(target) ?? 1,
      );

      if (resolution.kind !== 'resolved') {
        // No captured reply / unattributable reply: the "unfulfilled handoff"
        // lead shape. Neutral cue only.
        ctx.cue({
          marker: 'handoff_result_unclear',
          event: invoke,
          payload: { delegatedTo: target, resolutionKind: resolution.kind },
        });
        continue;
      }

      const response = resolution.event;
      // A structured error reply is owned by the closed observation rule; a
      // structured ok reply is a clean handoff. Anything in between (unknown /
      // empty status) cannot be confirmed from state -> neutral cue.
      if (response.status !== 'ok' && response.status !== 'error') {
        ctx.cue({
          marker: 'handoff_result_unclear',
          event: invoke,
          payload: {
            delegatedTo: target,
            resolutionKind: 'resolved',
            responseEventId: response.eventId,
            responseStatus: response.status,
          },
        });
      }
    }

    return [];
  },
};
