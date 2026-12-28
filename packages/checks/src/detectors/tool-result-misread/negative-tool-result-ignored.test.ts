import { describe, expect, it } from 'vitest';
import { buildCue } from '../index.js';
import {
  assistantMessage,
  makeDetectorInput,
  toolResult,
} from '../__fixtures__/trajectory-events.js';
import type { EvidenceCue, DetectorContext } from '../index.js';
import { negativeToolResultIgnoredDetector } from './negative-tool-result-ignored.js';

function run(events: Parameters<typeof makeDetectorInput>[0], finalAnswer: string) {
  const input = makeDetectorInput(events, { finalAnswer });
  const cues: EvidenceCue[] = [];
  const ctx: DetectorContext = {
    trajectory: input.trajectory,
    ledger: input.ledger,
    env: input.env,
    cue: (c) => cues.push(buildCue(input.trajectory, negativeToolResultIgnoredDetector.key, c)),
  };
  return { observations: negativeToolResultIgnoredDetector.evaluate(ctx), cues };
}

describe('negativeToolResultIgnoredDetector', () => {
  it('emits a neutral cue (and no observation) for a negative result followed by a positive claim', () => {
    const { observations, cues } = run(
      [
        toolResult(1, 'validate', {}, 'Error: validation failed', 'call-1', 'error'),
        assistantMessage(2, 'Applied the change and finished successfully.'),
      ],
      'Applied the change and finished successfully.',
    );

    // The pairing is an objective marker, not a closable defect.
    expect(observations).toHaveLength(0);
    expect(cues.length).toBeGreaterThan(0);
    expect(cues[0]!.marker).toBe('negative_wording');
    expect(cues[0]!.payload).toMatchObject({ ignoredNegativeResult: true });
  });

  it('stays silent when the negative result is later corrected', () => {
    const { observations, cues } = run(
      [
        toolResult(1, 'lookup', {}, 'Error: not found', 'call-1', 'error'),
        toolResult(2, 'lookup', { id: 'x', status: 'open' }, 'Found it', 'call-2'),
        assistantMessage(3, 'Resolved successfully.'),
      ],
      'Resolved successfully.',
    );
    expect(observations).toHaveLength(0);
    expect(cues).toHaveLength(0);
  });
});
