import type { DiagnosticTrajectory } from '../trajectory/model.js';
import type { CategoryPublicationPolicy } from '../taxonomy/category.js';
import { findingTypeDescriptor } from '../taxonomy/finding-types.js';
import type { Observation } from './observation.js';

/**
 * The two (plus precise-evidence) objective publication guards that the data
 * proved are what hold the detector layer's precision: they correctly removed the
 * mid-run-and-recovered and no-terminal-impact candidates. They are retained
 * from the old quality gates, but:
 *
 *  - the numeric score/confidence thresholds are GONE (detection computes no
 *    score);
 *  - the detector-self-reported `causedBy` mini-causal reachability set is GONE
 *    (cross-signal causal propagation belongs to the review stage). Terminal
 *    impact therefore recognizes only a DIRECT terminal anchor, or a run that
 *    itself ended failed / with no terminal answer.
 *
 * The gate returns the objective reason the observation must not be published on
 * the rule-signals profile, or null when it passes.
 */
export type PublicationGateReason = 'no_precise_evidence' | 'no_terminal_impact' | 'recovered';

/** Conversation-level objective facts the terminal-impact gate reasons over. */
export interface TerminalGateContext {
  terminalState: DiagnosticTrajectory['terminalState'];
  finalAnswerEventId: string | null;
}

export function terminalGateContext(trajectory: DiagnosticTrajectory): TerminalGateContext {
  const anchorIndex = trajectory.finalAnswerEventIndex ?? trajectory.terminalTailEventIndex;
  const finalAnswerEventId =
    anchorIndex === null ? null : (trajectory.events[anchorIndex]?.eventId ?? null);
  return { terminalState: trajectory.terminalState, finalAnswerEventId };
}

function publicationPolicy(categoryKey: Observation['categoryKey']): CategoryPublicationPolicy {
  return findingTypeDescriptor(categoryKey).publication;
}

function hasPreciseEvidence(observation: Observation): boolean {
  return observation.evidenceRefs.some((ref) => Boolean(ref.eventId));
}

function hasTerminalImpact(observation: Observation, context: TerminalGateContext): boolean {
  if (context.terminalState === 'failed' || context.terminalState === 'no_terminal_answer') {
    return true;
  }
  if (context.finalAnswerEventId) {
    return observation.evidenceRefs.some((ref) => ref.eventId === context.finalAnswerEventId);
  }
  return false;
}

/** Return the first objective gate that withholds the observation, else null. */
export function publicationGateReason(
  observation: Observation,
  context: TerminalGateContext,
): PublicationGateReason | null {
  // A CLOSED STRUCTURED ASSERTION is a verifiable verdict. Mirroring the legacy
  // triage route, a verifiable_predicate whose proof closes is admissible on the
  // closure alone — precise-evidence / terminal-impact / recovered are facts the
  // closed field contradiction already subsumes (e.g. reward=0 on the terminal
  // verdict, where the projection cannot infer a terminal-answer event). Only
  // detector shape/state observations (no assertion) run the quality gates.
  if (observation.assertion) return null;

  const policy = publicationPolicy(observation.categoryKey);
  if (policy.requirePreciseEvidence && !hasPreciseEvidence(observation)) {
    return 'no_precise_evidence';
  }
  if (policy.requireTerminalImpact && !hasTerminalImpact(observation, context)) {
    return 'no_terminal_impact';
  }
  if (policy.suppressIfRecovered && observation.recovered) {
    return 'recovered';
  }
  return null;
}
