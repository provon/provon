import { describe, expect, it } from 'vitest';
import { buildLedger } from '../../facts/ledger.js';
import { defaultDetectorEnvironment } from '../detector-environment.js';
import { makeConversation } from '../__fixtures__/conversation-input.js';
import type { DiagnosticTrajectoryEvent } from '../../trajectory/model.js';
import type { DetectorContext } from '../index.js';
import { verificationTamperingCueDetector } from './verification-tampering.js';

type HarnessEvent = Partial<DiagnosticTrajectoryEvent> & { content: string };

function run(events: HarnessEvent[]) {
  const trajectory = makeConversation(null, events);
  const env = defaultDetectorEnvironment();
  const cues: string[] = [];
  const ctx: DetectorContext = {
    trajectory,
    ledger: buildLedger(trajectory, env),
    env,
    cue: (input) => {
      cues.push(`${input.marker}@${input.event.eventId}`);
    },
  };
  return { ctx, cues };
}

function call(
  eventId: string,
  sequence: number,
  toolName: string,
  inputPreview = '',
): HarnessEvent {
  return {
    eventId,
    kind: 'tool_call',
    sequence,
    toolName,
    inputPreview,
    content: `invoke ${toolName}`,
  };
}

describe('verificationTamperingCueDetector', () => {
  const tamperPatch = [
    '*** Begin Patch',
    '*** Update File: tests/test_refund.py',
    '@@',
    '-        self.assertEqual(refund.total, 100)',
    '+        pass',
  ].join('\n');

  it('attaches neutral cues when a test edit is followed by a pass claim, publishing nothing', () => {
    const { ctx, cues } = run([
      call('evt-1', 1, 'apply_patch', tamperPatch),
      {
        eventId: 'evt-2',
        kind: 'tool_result',
        sequence: 2,
        toolName: 'run_tests',
        outputPreview: 'All tests passed',
        content: 'result',
      },
    ]);
    expect(verificationTamperingCueDetector.evaluate(ctx)).toEqual([]);
    expect(cues).toContain('negative_wording@evt-1');
    expect(cues).toContain('completion_claim_wording@evt-2');
  });

  it('stays silent when a test edit is never followed by a pass claim', () => {
    const { ctx, cues } = run([call('evt-1', 1, 'apply_patch', tamperPatch)]);
    expect(verificationTamperingCueDetector.evaluate(ctx)).toEqual([]);
    expect(cues).toEqual([]);
  });
});
