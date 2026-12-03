import { describe, expect, it } from 'vitest';
import type { Observation, EvidenceCue, DetectorContext } from '../index.js';
import type { DetectorInput } from '../types.js';
import {
  detectorInputFromEvents,
  invokeAgent,
  userMessage,
} from '../__fixtures__/delegation-input.js';
import { subagentDeadlockCueDetector } from './subagent-deadlock.js';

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

describe('subagentDeadlockCueDetector', () => {
  it('emits a neutral cue for repeated invocations of one subagent and never an observation', () => {
    const diag = detectorInputFromEvents([
      userMessage('u1', 0, 'Plan and implement'),
      invokeAgent('ia1', 1, 'implementer'),
      invokeAgent('ia2', 2, 'implementer'),
      invokeAgent('ia3', 3, 'implementer'),
    ]);
    const { observations, cues } = runCueDetector(subagentDeadlockCueDetector, diag);
    expect(observations).toHaveLength(0);
    expect(cues).toHaveLength(1);
    expect(cues[0]!.marker).toBe('handoff_result_unclear');
    expect(cues[0]!.payload).toMatchObject({ invocationCount: 3 });
  });

  it('stays silent below the repetition threshold', () => {
    const diag = detectorInputFromEvents([
      userMessage('u1', 0, 'Plan'),
      invokeAgent('ia1', 1, 'implementer'),
      invokeAgent('ia2', 2, 'implementer'),
    ]);
    const { observations, cues } = runCueDetector(subagentDeadlockCueDetector, diag);
    expect(observations).toHaveLength(0);
    expect(cues).toHaveLength(0);
  });
});
