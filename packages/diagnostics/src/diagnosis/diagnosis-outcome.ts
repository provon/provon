import type { DiagnosticTrajectory } from '../trajectory/model.js';
import type { ConversationDiagnosisOutcome } from '../findings/types.js';
import type { EvaluatedSignal } from '../signals/types.js';
import { isConfirmed } from './signal-decision.js';

export function computeDiagnosisOutcome(
  trajectory: DiagnosticTrajectory,
  assessments: readonly EvaluatedSignal[],
): ConversationDiagnosisOutcome {
  if (assessments.some(isConfirmed)) return 'failed';
  if (
    assessments.some(
      ({ decision }) =>
        decision.status === 'withheld' &&
        [
          'model_review_inconclusive',
          'proof_not_closed',
          'model_review_unavailable',
          'model_review_error',
          'causal_parent_not_published',
        ].includes(decision.reason),
    )
  ) {
    return 'degraded';
  }
  if (trajectory.terminalState === 'completed') return 'success';
  return 'unknown';
}

export function computeDiagnosisConfidence(assessments: readonly EvaluatedSignal[]): number {
  if (assessments.length === 0) return 0;
  return Math.max(0, ...assessments.map(({ signal }) => signal.confidence));
}
