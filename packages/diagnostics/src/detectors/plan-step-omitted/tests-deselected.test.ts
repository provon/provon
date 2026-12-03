import { describe, expect, it } from 'vitest';
import type { DiagnosticTrajectoryEvent } from '../../trajectory/model.js';
import { buildLedger } from '../../facts/ledger.js';
import { defaultDetectorEnvironment } from '../detector-environment.js';
import { makeConversation } from '../__fixtures__/conversation-input.js';
import type { EvidenceCue, DetectorContext } from '../index.js';
import { testsDeselectedCueDetector } from './tests-deselected.js';

type FixtureEvent = Partial<DiagnosticTrajectoryEvent> & { content: string };

function bashRun(args: {
  callId: string;
  sequence: number;
  command: string;
  result: string;
}): FixtureEvent[] {
  return [
    {
      eventId: `${args.callId}-call`,
      kind: 'tool_call',
      sequence: args.sequence,
      toolName: 'bash',
      toolCallId: args.callId,
      toolArguments: { command: args.command },
      content: 'Running the test suite',
    },
    {
      eventId: `${args.callId}-result`,
      kind: 'tool_result',
      sequence: args.sequence + 1,
      toolName: 'bash',
      toolCallId: args.callId,
      toolResult: args.result,
      content: args.result,
    },
  ];
}

function runDetector(events: FixtureEvent[]): { observations: unknown[]; cues: EvidenceCue[] } {
  const conversation = makeConversation(null, events);
  const env = defaultDetectorEnvironment();
  const cues: EvidenceCue[] = [];
  const ctx: DetectorContext = {
    trajectory: conversation,
    ledger: buildLedger(conversation, env),
    env,
    cue: (input) => {
      cues.push({
        id: 'cue-test',
        detectorKey: testsDeselectedCueDetector.key,
        marker: input.marker,
        eventId: input.event.eventId,
        spanId: input.event.spanId,
        stepIndex: input.event.stepIndex,
        quote: input.quote ?? null,
        payload: input.payload ?? null,
      });
    },
  };
  return { observations: testsDeselectedCueDetector.evaluate(ctx), cues };
}

const HIGH_RATIO =
  'collected 250 items / 143 deselected / 107 selected\n' +
  '================ 105 passed, 2 skipped, 143 deselected in 0.99s ================';

describe('testsDeselectedCueDetector', () => {
  it('emits a neutral tests_deselected cue (never an observation) for a high deselected share', () => {
    const { observations, cues } = runDetector([
      ...bashRun({
        callId: 'run-a',
        sequence: 1,
        command: 'pytest -k "not keysight"',
        result: HIGH_RATIO,
      }),
    ]);
    expect(observations).toHaveLength(0);
    expect(cues).toHaveLength(1);
    const cue = cues[0]!;
    expect(cue.marker).toBe('tests_deselected');
    expect(cue.eventId).toBe('run-a-result');
    expect(cue.payload).toMatchObject({ deselected: 143, collected: 250, total: 250 });
  });

  it('emits no cue when the deselected share is small', () => {
    const { observations, cues } = runDetector([
      ...bashRun({
        callId: 'run-a',
        sequence: 1,
        command: 'pytest',
        result:
          'collected 84 items / 4 deselected / 80 selected\n78 passed, 2 skipped, 4 deselected in 5s',
      }),
    ]);
    expect(observations).toHaveLength(0);
    expect(cues).toHaveLength(0);
  });

  it('emits no cue when the run itself failed', () => {
    const { observations, cues } = runDetector([
      ...bashRun({
        callId: 'run-a',
        sequence: 1,
        command: 'pytest -k "not keysight"',
        result:
          'collected 250 items / 142 deselected / 108 selected\n1 failed, 9 passed, 142 deselected',
      }),
    ]);
    expect(observations).toHaveLength(0);
    expect(cues).toHaveLength(0);
  });
});
