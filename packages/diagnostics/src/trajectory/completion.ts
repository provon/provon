/**
 * Run completion mode / terminal signal.
 *
 * The fact layer (`@provon/observability`) projects, for each conversation, an
 * explicit **completion mode** — `final-message | structured-terminal |
 * either | unknown` — together with an `authoritativeRunEnded` flag. That
 * contract declares *how the run is meant to close*; it is the sole authority the
 * terminal-answer detectors read.
 *
 * Why a completion mode rather than ad-hoc tail scanning: "no final assistant text" on
 * its own never proves the agent finalized without answering. The runtime may have
 * cut the run short, coverage may have omitted the tail, a structured terminal
 * hand-off may have closed the run, or the user may have stopped it — and, most
 * importantly, a source that declares no completion protocol at all never states
 * that a final prose answer is required. Treating a missing final text as a
 * defect in any of those cases blames the agent for a run whose completion
 * protocol we never observed.
 *
 * Invariants (the rule lives here, in exactly one place):
 *  - A fact-layer `unknown` completion mode is **never** upgraded to a
 *    missing-answer defect. No source, tool, or case heuristic may infer a
 *    final-message requirement the protocol did not declare.
 *  - `confirmed_absent` requires BOTH:
 *      1. an explicit final-required mode (`final-message` or `either`), and
 *      2. an authoritative run end (`authoritativeRunEnded === true`).
 *  - `structured-terminal` runs close by a machine-readable root-boundary signal;
 *    a trailing prose answer is not the completion artifact, so its absence is
 *    never a defect.
 *
 * Diagnostics states (the projection of the fact-layer contract):
 * - `final_answer`      — a self-declared terminal answer was projected. Inspect
 *                         its wording; do not report a missing answer.
 * - `user_termination`  — the user closed the conversation at the true tail.
 * - `structured_handoff` — a successful structured terminal transfer was the last
 *                         work event.
 * - `abstain`           — the mode is unknown / structured-terminal, the run
 *                         did not authoritatively end, activity was empty, or the
 *                         runtime cut the run short. No missing-answer signal may
 *                         be published.
 * - `confirmed_absent`  — a final-message mode is in force, the run ended
 *                         authoritatively with complete coverage, no legal tail
 *                         termination applies, and no final answer was projected.
 *                         This is the ONLY state a `no_terminal_answer` signal may
 *                         be published on.
 */

import { normalizedText } from './projection.js';
import type { DiagnosticTrajectoryEvent } from './projection.js';
import type { DetectorInput } from '../detectors/types.js';
import { isRuntimeSystemBoundary } from './runtime-boundary.js';

export type CompletionAssessmentAbstainReason =
  | 'unknown_mode'
  | 'structured_terminal'
  | 'run_not_ended'
  | 'runtime_interruption'
  | 'no_activity';

export type CompletionAssessment =
  | { readonly kind: 'final_answer'; readonly event: DiagnosticTrajectoryEvent | null }
  | { readonly kind: 'user_termination' }
  | { readonly kind: 'structured_handoff'; readonly event: DiagnosticTrajectoryEvent }
  | { readonly kind: 'abstain'; readonly reason: CompletionAssessmentAbstainReason }
  | { readonly kind: 'confirmed_absent' };

/** Last event that represents agent work (not a user input message). */
export function lastWorkEvent(
  events: readonly DiagnosticTrajectoryEvent[],
): DiagnosticTrajectoryEvent | null {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    // Exclude user input messages and chat-operation inference spans.
    if (e.kind === 'user_message') continue;
    if (e.kind === 'inference' && e.operationName === 'chat') continue;
    return e;
  }
  return null;
}

/** Last user message in the trajectory. */
export function lastUserMessage(
  events: readonly DiagnosticTrajectoryEvent[],
): DiagnosticTrajectoryEvent | null {
  for (let i = events.length - 1; i >= 0; i--) {
    if (events[i]!.kind === 'user_message') return events[i]!;
  }
  return null;
}

/** A successful structured terminal transfer (human/agent hand-off). */
export function isSuccessfulTerminalHandoff(
  ctx: DetectorInput,
  event: DiagnosticTrajectoryEvent,
): boolean {
  if (
    event.kind !== 'tool_call' &&
    event.kind !== 'tool_result' &&
    event.operationName !== 'tool'
  ) {
    return false;
  }
  const toolName = (event.toolName ?? '').toLowerCase();
  return ctx.env.toolBehavior?.isTerminalHandoff?.(toolName, event.status) === true;
}

/**
 * Whether the user closed the conversation at the true tail: the last user
 * message post-dates the last agent work and reads as a closing phrase. Stop
 * wording is lexicon-driven (locale-extensible), never a source/tool/case
 * special-case.
 */
function isUserTailTermination(ctx: DetectorInput): boolean {
  const conversation = ctx.trajectory;
  const work = lastWorkEvent(conversation.events);
  const user = lastUserMessage(conversation.events);
  if (!user || (work !== null && (user.sequence ?? -1) <= (work.sequence ?? -1))) return false;
  const text = (user.content ?? user.inputPreview ?? '').trim();
  return Boolean(text && ctx.env.lexicon.matches('userTermination', text));
}

/**
 * Project the run's completion mode. See the {@link CompletionAssessment} docs
 * for state meaning; the order below is the decision order. The fact-layer
 * completion mode is read verbatim and is never re-derived or upgraded.
 */
export function assessCompletionState(ctx: DetectorInput): CompletionAssessment {
  const conversation = ctx.trajectory;
  const events = conversation.events;

  // No observable run at all: there is nothing to judge.
  if (events.length === 0) return { kind: 'abstain', reason: 'no_activity' };

  // A self-declared terminal answer takes precedence: inspect its wording. The
  // run is not missing an answer regardless of the completion mode or what follows it.
  const finalEvent =
    conversation.finalAnswerEventIndex !== null
      ? (events[conversation.finalAnswerEventIndex] ?? null)
      : null;
  if (normalizedText(conversation.finalAnswer)) {
    return { kind: 'final_answer', event: finalEvent };
  }

  // The fact layer did not declare that a final message is required. This is the
  // primary gate: an unknown mode (a source with no declared completion
  // protocol, partial coverage, or no root boundary) is a mandatory abstention
  // and is NEVER upgraded into a missing-answer defect.
  switch (conversation.completionMode) {
    case 'unknown':
      return { kind: 'abstain', reason: 'unknown_mode' };
    // The run closes by a structured machine-readable terminal signal; a trailing
    // prose answer is not the completion artifact, so its absence is not a defect.
    case 'structured-terminal':
      return { kind: 'abstain', reason: 'structured_terminal' };
    // `final-message` and `either`: a final answer IS required. Now the run must
    // have authoritatively ended before we can call a missing answer confirmed.
    case 'final-message':
    case 'either':
      break;
  }

  // The mode requires a final message, but the fact layer cannot confirm the
  // run actually ended (coverage gap, no authoritative root boundary, or a
  // truncated trace). The tail may still hold the missing answer — abstain.
  if (!conversation.authoritativeRunEnded) {
    return { kind: 'abstain', reason: 'run_not_ended' };
  }

  // The runtime/system itself cut the run short at the tail: there is no agent
  // finalization to judge. A tool the agent itself invoked (even one that errored)
  // is agent activity and does NOT count as a runtime cutoff.
  const tail = events[events.length - 1] ?? null;
  if (tail && isRuntimeSystemBoundary(tail)) {
    return { kind: 'abstain', reason: 'runtime_interruption' };
  }

  // The user stopped the conversation at the tail.
  if (isUserTailTermination(ctx)) return { kind: 'user_termination' };

  // A successful structured hand-off closed the run as the last work event.
  const work = lastWorkEvent(events);
  if (work && isSuccessfulTerminalHandoff(ctx, work)) {
    return { kind: 'structured_handoff', event: work };
  }

  // Final-message contract in force, run ended authoritatively, coverage complete,
  // and no legal tail termination — the agent stopped without the answer the
  // protocol required.
  return { kind: 'confirmed_absent' };
}
