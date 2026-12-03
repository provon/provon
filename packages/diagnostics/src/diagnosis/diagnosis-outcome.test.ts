import { describe, expect, it } from 'vitest';
import { diagnosticSignalFixture } from '../__fixtures__/diagnostic-signal.js';
import {
  diagnosticEventFixture,
  diagnosticTrajectoryFixture,
} from '../__fixtures__/diagnostic-trajectory.js';
import type { EvaluatedSignal } from '../signals/types.js';
import { computeDiagnosisConfidence, computeDiagnosisOutcome } from './diagnosis-outcome.js';

function assessment(decision: EvaluatedSignal['decision'], confidence = 0.8): EvaluatedSignal {
  return {
    signal: diagnosticSignalFixture({ confidence }),
    decision,
    observationRole: 'independent',
    rootSignalId: null,
  };
}

describe('diagnosis outcome', () => {
  const trajectory = diagnosticTrajectoryFixture([
    diagnosticEventFixture({ kind: 'assistant_message', isFinalAnswer: true }),
  ]);

  it('prioritizes published failure, then degraded uncertainty, then terminal success', () => {
    expect(
      computeDiagnosisOutcome(trajectory, [assessment({ status: 'confirmed', source: 'review' })]),
    ).toBe('failed');
    expect(
      computeDiagnosisOutcome(trajectory, [
        assessment({ status: 'withheld', reason: 'proof_not_closed' }),
      ]),
    ).toBe('degraded');
    expect(computeDiagnosisOutcome(trajectory, [])).toBe('success');
  });

  it('uses the maximum signal confidence and returns zero for no signals', () => {
    expect(
      computeDiagnosisConfidence([
        assessment({ status: 'withheld', reason: 'model_review_unavailable' }, 0.4),
        assessment({ status: 'withheld', reason: 'model_review_unavailable' }, 0.9),
      ]),
    ).toBe(0.9);
    expect(computeDiagnosisConfidence([])).toBe(0);
  });
});
