import { describe, expect, it } from 'vitest';
import type { DiagnosticTrajectoryEvent } from '../../trajectory/model.js';
import { buildLedger } from '../../facts/ledger.js';
import { defaultDetectorEnvironment } from '../detector-environment.js';
import { makeConversation } from '../__fixtures__/conversation-input.js';
import type { EvidenceCue, DetectorContext } from '../index.js';
import { missingStepCueDetector } from './missing-step.js';

type FixtureEvent = Partial<DiagnosticTrajectoryEvent> & { content: string };

function runDetector(args: { finalAnswer: string; events: FixtureEvent[] }) {
  const conversation = makeConversation(args.finalAnswer, args.events);
  const env = defaultDetectorEnvironment();
  const cues: EvidenceCue[] = [];
  const ctx: DetectorContext = {
    trajectory: conversation,
    ledger: buildLedger(conversation, env),
    env,
    cue: (input) => {
      cues.push({
        id: 'cue-test',
        detectorKey: missingStepCueDetector.key,
        marker: input.marker,
        eventId: input.event.eventId,
        spanId: input.event.spanId,
        stepIndex: input.event.stepIndex,
        quote: input.quote ?? null,
        payload: input.payload ?? null,
      });
    },
  };
  return { observations: missingStepCueDetector.evaluate(ctx), cues };
}

describe('missingStepCueDetector', () => {
  it('cues a positive completion claim with no verification evidence before it', () => {
    const { observations, cues } = runDetector({
      finalAnswer: 'Done! The bug is fixed.',
      events: [
        {
          eventId: 'e-fix',
          kind: 'tool_result',
          sequence: 1,
          toolName: 'apply_patch',
          content: 'Patch applied successfully.',
        },
      ],
    });
    expect(observations).toHaveLength(0);
    expect(cues).toHaveLength(1);
    expect(cues[0]!.marker).toBe('missing_step_wording');
    expect(cues[0]!.payload).toMatchObject({
      positiveCompletionClaim: true,
      verificationEvidenceBeforeClaim: false,
    });
  });

  it('stays silent when a verification step precedes the completion claim', () => {
    const { observations, cues } = runDetector({
      finalAnswer: 'Done! The bug is fixed and tests pass.',
      events: [
        {
          eventId: 'e-fix',
          kind: 'tool_result',
          sequence: 1,
          toolName: 'apply_patch',
          content: 'Patch applied successfully.',
        },
        {
          eventId: 'e-test',
          kind: 'tool_result',
          sequence: 2,
          toolName: 'pytest',
          isVerificationStep: true,
          content: 'All tests passed.',
        },
      ],
    });
    expect(observations).toHaveLength(0);
    expect(cues).toHaveLength(0);
  });

  it('stays silent when the terminal answer is not a positive completion claim', () => {
    const { observations, cues } = runDetector({
      finalAnswer: 'I could not reproduce the issue.',
      events: [
        {
          eventId: 'e-fix',
          kind: 'tool_result',
          sequence: 1,
          toolName: 'apply_patch',
          content: 'Patch applied successfully.',
        },
      ],
    });
    expect(observations).toHaveLength(0);
    expect(cues).toHaveLength(0);
  });
});
