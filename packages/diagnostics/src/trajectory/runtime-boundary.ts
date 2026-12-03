import type { DiagnosticTrajectory, DiagnosticTrajectoryEvent } from './model.js';

/**
 * Run-termination boundary detection.
 *
 * A run can end two ways:
 *
 *  1. The agent declares completion (or reports its own explicit failure) and
 *     the runtime stops normally. The trailing assistant message IS a
 *     self-declared terminal answer.
 *  2. The runtime cuts the run short — a runtime error, a guardrail trigger,
 *     an unhandled exception, or a max-rounds / timeout cutoff. In that case the
 *     last assistant message is mid-work text the runtime surfaced before dying;
 *     it is NOT a self-declared final answer, and any delegation after which the
 *     run died never had a chance to run.
 *
 * Detectors that reason about "the agent finalized while the goal was
 * unsatisfied" or "the orchestrator dropped a delegation" must abstain on a
 * type-2 run: there is no agent finalization and no dropped delegation, only a
 * truncated run.
 *
 * The structural marker for a cutoff is an error-status event emitted by the
 * runtime/system itself at the tail of the run — not a user/assistant message
 * and not a tool the agent called. Runtime adapters stamp those boundaries with
 * the generic title `runtime event` or a `runtime` participant; anything else is
 * agent activity and never a cutoff.
 */

/**
 * The generic title runtime adapters stamp on a process/log boundary event. It
 * is the *documented*, vendor-neutral title text of the runtime-origin marker
 * (see module docs), not a product name; adapters that carry the marker more
 * faithfully set `participantRole === 'runtime'` or emit an OTel `log` source,
 * both of which are preferred over the title string.
 */
export const RUNTIME_BOUNDARY_TITLE = 'runtime event';

/**
 * Whether the event originates from the runtime/system itself rather than agent
 * or tool activity. Structural signals win: the participant role/name is the
 * machine-readable marker, an OTel `log` record is an unambiguous runtime log
 * line, and the generic `runtime event` title is the tolerated last-resort
 * title text documented for adapters that stamp only a title.
 */
export function isRuntimeOriginatedEvent(event: DiagnosticTrajectoryEvent): boolean {
  if (event.participantRole === 'runtime') return true;
  if ((event.participantName ?? '').trim().toLowerCase() === 'runtime') return true;
  if (event.source === 'log') return true;
  if (event.title.trim().toLowerCase() === RUNTIME_BOUNDARY_TITLE) return true;
  return false;
}

/**
 * The terminal event that proves the runtime cut the run short, or null when the
 * run ended in an ordinary agent completion (or the boundary is unknown).
 */
export function terminalInterruptionEvent(
  trajectory: DiagnosticTrajectory,
): DiagnosticTrajectoryEvent | null {
  const terminal = lastEventBySequence(trajectory);
  if (!terminal) return null;
  return isRuntimeInterruptionEvent(terminal) ? terminal : null;
}

/**
 * Whether the runtime cut the run short strictly after `afterEvent`. A no-response
 * handoff whose expected responder never ran because the runtime died right after
 * the invoke is a truncated run, not a dropped delegation.
 */
export function runInterruptedAfter(
  trajectory: DiagnosticTrajectory,
  afterEvent: DiagnosticTrajectoryEvent,
): boolean {
  const cutoff = terminalInterruptionEvent(trajectory);
  if (!cutoff) return false;
  return (cutoff.sequence ?? -1) > (afterEvent.sequence ?? -1);
}

/**
 * Whether `event` looks like a runtime/system cutoff boundary rather than agent
 * or tool activity.
 */
function isRuntimeInterruptionEvent(event: DiagnosticTrajectoryEvent): boolean {
  // The runtime itself emitted this boundary: the participant is the runtime, or
  // the event title names the generic runtime-event boundary. A runtime/system
  // event is always a cutoff marker even when its status field is not explicitly
  // 'error' (e.g. "Max rounds reached" carries no error status in some
  // projections).
  if (isRuntimeSystemBoundary(event)) return true;
  // A user/assistant message is always agent/user activity, even when it carries
  // an error status — that is the agent reporting its own outcome, which
  // downstream detectors already model as an explicit failure.
  if (event.kind === 'user_message' || event.kind === 'assistant_message') return false;
  // For non-runtime events, require an explicit error status to count as a
  // cutoff (a tool error the agent can recover from is not a run cutoff).
  return event.status === 'error';
}

/**
 * The strict "the runtime itself emitted this" predicate: the participant role or
 * name is the runtime, or the event title carries the documented generic
 * runtime-event boundary. This is the completion-contract signal for a run the
 * runtime cut short. Deliberately does NOT include OTel `log` records — a bare
 * log line is not, by itself, proof of a run cutoff.
 */
export function isRuntimeSystemBoundary(event: DiagnosticTrajectoryEvent): boolean {
  if (event.participantRole === 'runtime') return true;
  if ((event.participantName ?? '').trim().toLowerCase() === 'runtime') return true;
  if (event.title.trim().toLowerCase() === RUNTIME_BOUNDARY_TITLE) return true;
  return false;
}

function lastEventBySequence(trajectory: DiagnosticTrajectory): DiagnosticTrajectoryEvent | null {
  let terminal: DiagnosticTrajectoryEvent | null = null;
  for (const event of trajectory.events) {
    if (event.sequence === null) continue;
    if (!terminal || event.sequence > (terminal.sequence ?? -1)) terminal = event;
  }
  return terminal;
}
