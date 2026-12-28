import { describe, expect, it } from 'vitest';
import { checkSignalFixture } from '../__fixtures__/check-signal.js';
import { checkEventFixture, checkTrajectoryFixture } from '../__fixtures__/check-trajectory.js';
import type { EvaluatedSignal } from '../signals/types.js';
import { computeCheckConfidence, computeCheckOutcome } from './check-outcome.js';

function assessment(decision: EvaluatedSignal['decision'], confidence = 0.8): EvaluatedSignal {
  return {
    signal: checkSignalFixture({ confidence }),
    decision,
    observationRole: 'independent',
    rootSignalId: null,
  };
}

describe('check outcome', () => {
  const trajectory = checkTrajectoryFixture([
    checkEventFixture({ kind: 'assistant_message', isFinalAnswer: true }),
  ]);

  it('prioritizes published failure, then degraded uncertainty, then terminal success', () => {
    expect(
      computeCheckOutcome(trajectory, [assessment({ status: 'confirmed', source: 'review' })]),
    ).toBe('failed');
    expect(
      computeCheckOutcome(trajectory, [
        assessment({ status: 'withheld', reason: 'proof_not_closed' }),
      ]),
    ).toBe('degraded');
    expect(computeCheckOutcome(trajectory, [])).toBe('success');
  });

  it('uses the maximum signal confidence and returns zero for no signals', () => {
    expect(
      computeCheckConfidence([
        assessment({ status: 'withheld', reason: 'model_review_unavailable' }, 0.4),
        assessment({ status: 'withheld', reason: 'model_review_unavailable' }, 0.9),
      ]),
    ).toBe(0.9);
    expect(computeCheckConfidence([])).toBe(0);
  });
});
