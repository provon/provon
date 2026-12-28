import { describe, expect, it } from 'vitest';
import type { Observation, EvidenceCue, DetectorContext } from '../index.js';
import type { DetectorInput } from '../types.js';
import { step, trajectory, buildDetectorInput } from '../__fixtures__/trajectory.js';
import { excessiveTurnsCueDetector } from './excessive-turns.js';

function runCueDetector(
  detector: { evaluate(ctx: DetectorContext): Observation[] },
  diag: DetectorInput,
): { observations: Observation[]; cues: EvidenceCue[] } {
  const cues: EvidenceCue[] = [];
  const ctx: DetectorContext = {
    trajectory: diag.trajectory,
    ledger: diag.ledger,
    env: diag.env,
    cue: (cue) => cues.push(cue),
  };
  return { observations: detector.evaluate(ctx), cues };
}

describe('excessiveTurnsCueDetector', () => {
  it('emits a neutral cue when a long run never reaches a final answer', () => {
    const diag = buildDetectorInput(
      trajectory({
        finalAnswer: null,
        terminalState: 'no_terminal_answer',
        steps: Array.from({ length: 45 }, (_, i) =>
          step(i, { title: `step ${i}`, outputPreview: `working on item ${i}` }),
        ),
      }),
    );
    const { observations, cues } = runCueDetector(excessiveTurnsCueDetector, diag);
    expect(observations).toHaveLength(0);
    expect(cues).toHaveLength(1);
    expect(cues[0]!.marker).toBe('non_completion_wording');
  });

  it('stays silent once the run converges on a final answer', () => {
    const diag = buildDetectorInput(
      trajectory({
        finalAnswer: 'Done.',
        terminalState: 'completed',
        steps: Array.from({ length: 45 }, (_, i) =>
          step(i, { title: `step ${i}`, outputPreview: `working on item ${i}` }),
        ),
      }),
    );
    const { observations, cues } = runCueDetector(excessiveTurnsCueDetector, diag);
    expect(observations).toHaveLength(0);
    expect(cues).toHaveLength(0);
  });
});
