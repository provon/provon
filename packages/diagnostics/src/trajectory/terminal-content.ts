/**
 * Unified accessor for the terminal claim content detectors analyze.
 *
 * The fact layer only marks a user-facing final answer when the runtime protocol
 * provides one. When it does not, the run may still have ended on a terminal
 * artifact (a subagent action report) anchored at the root tail. Detectors that
 * judge the terminal claim (unsupported claim, negative result ignored, misread)
 * must analyze that artifact rather than silently abstaining because
 * `finalAnswer` is null. This centralizes the fallback so every detector uses
 * the same source-agnostic rule:
 *
 * - text:          the user-facing answer, else the last cross-layer artifact;
 * - anchor index:  the answer event, else the root tail event (the terminal
 *                  reachability anchor);
 * - positive outcome: whether that text claims a positive outcome.
 */
import type { DetectorEnvironment } from '../detectors/types.js';
import type { DiagnosticTrajectory } from './model.js';
import { normalizedText } from './projection.js';
import { claimsPositiveOutcome } from '../lexicon/outcome.js';

export interface TerminalClaim {
  text: string | null;
  anchorEventIndex: number | null;
  isPositiveOutcome: boolean;
}

export function terminalClaim(
  trajectory: DiagnosticTrajectory,
  env: DetectorEnvironment,
): TerminalClaim {
  const normalized = normalizedText(trajectory.finalAnswer ?? trajectory.terminalArtifactText);
  const text = normalized === '' ? null : normalized;
  const anchorEventIndex = trajectory.finalAnswerEventIndex ?? trajectory.terminalTailEventIndex;
  return {
    text,
    anchorEventIndex,
    isPositiveOutcome: text ? claimsPositiveOutcome(env.lexicon, text) : false,
  };
}
