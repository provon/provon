import { normalizedText } from '../projection.js';
import type { DiagnosticTrajectoryEvent } from '../projection.js';
import { isMatchingParticipant, participantName } from '../../detectors/signal-builder.js';
import type { DetectorEnvironment } from '../../detectors/types.js';
import { reportsGoalFailure } from '../../lexicon/outcome.js';
import { isInvokeAgentSpan } from '../event-roles.js';

// ---------------------------------------------------------------------------
// Subagent handoff response resolution (call graph)
//
// Pure resolution of which event carries a subagent's response for a given
// invoke_agent event. Shared by the subagent-handoff detector, the
// agent-loop detector and the incomplete-handoff-result-adoption detector.
// ---------------------------------------------------------------------------

export type SubagentResolutionResult =
  | { kind: 'resolved'; event: DiagnosticTrajectoryEvent }
  | { kind: 'no_response' }
  | { kind: 'ambiguous' };

/**
 * Resolve the subagent response for a given invoke_agent event.
 *
 * Primary: direct invocationId match.
 * Secondary: parentSpanId linkage — BFS over span parent chains.
 * Fallback: target-participant matching — only when there is exactly one
 * invocation to this target (no concurrency ambiguity).
 *
 * Returns 'ambiguous' when multiple invocations to the same target exist
 * without invocationId or parentSpanId linkage; detectors must abstain rather
 * than guess attribution.
 */
export function resolveSubagentResponse(
  events: readonly DiagnosticTrajectoryEvent[],
  invoke: DiagnosticTrajectoryEvent,
  target: string,
  invokeCountForTarget: number,
): SubagentResolutionResult {
  if (invoke.invocationId) {
    const direct = events
      .filter(
        (e) =>
          e.eventId !== invoke.eventId &&
          e.invocationId === invoke.invocationId &&
          (e.sequence ?? -1) >= (invoke.sequence ?? -1),
      )
      .sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0));
    if (direct.length > 0) {
      return { kind: 'resolved', event: pickResponseEvent(direct) };
    }
  }

  if (invoke.spanId) {
    const descendants = findSpanDescendants(events, invoke.spanId);
    if (descendants.length > 0) {
      return { kind: 'resolved', event: pickResponseEvent(descendants) };
    }
  }

  const later = events
    .filter(
      (e) =>
        !isInvokeAgentSpan(e) &&
        (e.sequence ?? -1) > (invoke.sequence ?? -1) &&
        isMatchingParticipant(e, target),
    )
    .sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0));

  // With multiple invocations to one target, participant matching cannot tell
  // which call a response belongs to. When responses exist that is genuinely
  // ambiguous → abstain. When no participant events follow at all, every
  // invocation is simply unanswered, which is safe to report.
  if (invokeCountForTarget === 1) {
    if (later.length > 0) {
      return { kind: 'resolved', event: pickResponseEvent(later) };
    }
    return { kind: 'no_response' };
  }

  if (later.length === 0) return { kind: 'no_response' };
  return { kind: 'ambiguous' };
}

export function hasReliableLinkage(
  invoke: DiagnosticTrajectoryEvent,
  event: DiagnosticTrajectoryEvent,
  events: readonly DiagnosticTrajectoryEvent[],
): boolean {
  if (invoke.invocationId && event.invocationId === invoke.invocationId) return true;
  if (invoke.spanId) {
    const descendants = findSpanDescendants(events, invoke.spanId);
    if (descendants.some((d) => d.eventId === event.eventId)) return true;
  }
  return false;
}

/**
 * Pick the authoritative response event from attributed descendants.
 * Prefer an error event; otherwise the last non-message event; fall
 * back to the last descendant overall.
 */
export function pickResponseEvent(
  descendants: DiagnosticTrajectoryEvent[],
): DiagnosticTrajectoryEvent {
  const failed = descendants.filter((e) => e.status === 'error');
  if (failed.length > 0) return failed[failed.length - 1]!;

  // Prefer a terminal assistant message: it is the subagent's actual response
  // and carries reliable self-reported outcome wording, while a companion
  // inference span may have only an unknown status.
  const messages = descendants.filter((e) => e.kind === 'assistant_message');
  if (messages.length > 0) return messages[messages.length - 1]!;

  const nonMessage = descendants.filter(
    (e) => e.kind !== 'assistant_message' && e.kind !== 'user_message',
  );
  const pool = nonMessage.length > 0 ? nonMessage : descendants;
  return pool[pool.length - 1]!;
}

/** BFS over parentSpanId chains to find all events descended from rootSpanId. */
export function findSpanDescendants(
  events: readonly DiagnosticTrajectoryEvent[],
  rootSpanId: string,
): DiagnosticTrajectoryEvent[] {
  const byParent = new Map<string, DiagnosticTrajectoryEvent[]>();
  for (const event of events) {
    if (event.parentSpanId) {
      const list = byParent.get(event.parentSpanId) ?? [];
      list.push(event);
      byParent.set(event.parentSpanId, list);
    }
  }

  const descendants: DiagnosticTrajectoryEvent[] = [];
  const queue: string[] = [rootSpanId];
  const visited = new Set<string>();

  while (queue.length > 0) {
    const spanId = queue.shift()!;
    if (visited.has(spanId)) continue;
    visited.add(spanId);

    for (const child of byParent.get(spanId) ?? []) {
      descendants.push(child);
      if (child.spanId) queue.push(child.spanId);
    }
  }

  descendants.sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0));
  return descendants;
}

/**
 * Success classification for a subagent response.
 *
 * Structured failure status wins outright. Otherwise self-reported outcome
 * wording is authoritative even when the transport span is OK, but only for
 * an explicit report that the overall goal went unfulfilled ("I failed to
 * complete this task."). A merely empty/partial sub-result ("no results
 * found", "nothing to summarize") is not a failure. An empty/textless
 * response (e.g. a click) is a legitimate result.
 */
export function isSuccessfulResponse(
  env: DetectorEnvironment,
  event: DiagnosticTrajectoryEvent,
): boolean {
  if (event.status === 'error') return false;

  const text = normalizedText([event.content, event.outputPreview].filter(Boolean).join(' '));
  if (reportsGoalFailure(env.lexicon, text)) return false;
  return true;
}

export function responseText(event: DiagnosticTrajectoryEvent): string {
  return normalizedText([event.title, event.content].filter(Boolean).join('\n'));
}

export { participantName };
