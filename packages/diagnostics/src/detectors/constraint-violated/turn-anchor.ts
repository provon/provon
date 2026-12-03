import type { DiagnosticTrajectory, DiagnosticTrajectoryEvent } from '../../trajectory/model.js';
import type { DiagnosticEvidenceRef } from '../../trajectory/model.js';

/**
 * Embodied trajectories assign each tool call its own span id derived from the
 * assistant turn that issued it: `{case}__assistant_{n}__call_{k}`. The logical
 * unit a finding anchors on is the ASSISTANT TURN (`{case}__assistant_{n}`),
 * not one of its individual call spans — the baseline confirmed anchors are the
 * turn ids. This is a pure morphology of the id convention (no case literal):
 * strip the trailing `__call_{k}` index to recover the owning turn.
 */
const CALL_SPAN_SUFFIX = /__call_\d+$/;

/** The assistant-turn id that owns a call span id (unchanged when there is none). */
export function assistantTurnId(eventId: string): string {
  return eventId.replace(CALL_SPAN_SUFFIX, '');
}

/**
 * Build the evidence ref that anchors an observation on the assistant TURN
 * owning a tool-call event. For call-span ids this carries the stripped turn id
 * while preserving the underlying span/trace/step for grounding; otherwise it
 * is just the event's own ref.
 */
export function turnAnchorRef(
  conversation: DiagnosticTrajectory,
  event: DiagnosticTrajectoryEvent,
): DiagnosticEvidenceRef {
  void conversation;
  return {
    eventId: assistantTurnId(event.eventId),
    traceId: event.traceId,
    spanId: event.spanId,
    stepIndex: event.stepIndex,
    source: event.source === 'message' ? 'message' : 'span',
  };
}
