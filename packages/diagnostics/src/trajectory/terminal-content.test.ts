import { describe, it, expect } from 'vitest';
import { terminalClaim } from './terminal-content.js';
import type { DiagnosticTrajectory } from './model.js';
import { defaultDetectorEnvironment } from '../detectors/detector-environment.js';

const env = defaultDetectorEnvironment();

function partial(fields: Partial<DiagnosticTrajectory>): DiagnosticTrajectory {
  return fields as DiagnosticTrajectory;
}

describe('terminalClaim', () => {
  it('uses the user-facing answer when present', () => {
    const claim = terminalClaim(
      partial({
        finalAnswer: 'The task is complete and the price is $12.',
        finalAnswerEventIndex: 5,
        terminalArtifactText: 'internal action report',
        terminalTailEventIndex: 9,
      }),
      env,
    );
    expect(claim.text).toBe('The task is complete and the price is $12.');
    expect(claim.anchorEventIndex).toBe(5);
  });

  it('falls back to the terminal artifact and root tail when there is no answer', () => {
    const claim = terminalClaim(
      partial({
        finalAnswer: null,
        finalAnswerEventIndex: null,
        terminalArtifactText: 'I completed the requested action successfully.',
        terminalTailEventIndex: 3,
      }),
      env,
    );
    expect(claim.text).toBe('I completed the requested action successfully.');
    expect(claim.anchorEventIndex).toBe(3);
  });

  it('reports no positive outcome for empty terminal text', () => {
    const claim = terminalClaim(
      partial({
        finalAnswer: null,
        finalAnswerEventIndex: null,
        terminalArtifactText: null,
        terminalTailEventIndex: null,
      }),
      env,
    );
    expect(claim.text).toBeNull();
    expect(claim.isPositiveOutcome).toBe(false);
  });
});
