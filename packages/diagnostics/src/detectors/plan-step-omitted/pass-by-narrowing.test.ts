import { describe, expect, it } from 'vitest';
import type { DiagnosticTrajectoryEvent } from '../../trajectory/model.js';
import { buildLedger } from '../../facts/ledger.js';
import { defaultDetectorEnvironment } from '../detector-environment.js';
import { makeConversation } from '../__fixtures__/conversation-input.js';
import type { DetectorContext } from '../index.js';
import { passByNarrowingDetector } from './pass-by-narrowing.js';

type FixtureEvent = Partial<DiagnosticTrajectoryEvent> & { content: string };

function pytestRun(args: {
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

function submitClaim(sequence: number, content: string): FixtureEvent {
  return {
    eventId: `claim-${sequence}`,
    kind: 'tool_call',
    sequence,
    toolName: 'submit',
    content,
    evidenceRefs: [
      {
        eventId: `claim-${sequence}`,
        traceId: 'trace-test',
        spanId: `span-${sequence}`,
        stepIndex: sequence,
        source: 'span',
      },
    ],
  };
}

function evaluate(events: FixtureEvent[]) {
  const conversation = makeConversation(null, events);
  const env = defaultDetectorEnvironment();
  const ctx: DetectorContext = {
    trajectory: conversation,
    ledger: buildLedger(conversation, env),
    env,
    cue: () => undefined,
  };
  return { conversation, observations: passByNarrowingDetector.evaluate(ctx) };
}

const EARLY_FAILED =
  'collected 250 items / 142 deselected / 108 selected\n' +
  '================ 1 failed, 9 passed, 1 skipped, 142 deselected in 0.57s ================';
const LATER_GREEN =
  'collected 250 items / 143 deselected / 107 selected\n' +
  '================ 105 passed, 2 skipped, 143 deselected in 0.99s ================';

describe('passByNarrowingDetector', () => {
  it('closes a plan-step-omitted observation for fail -> -k deselect -> all-green', () => {
    const { observations } = evaluate([
      ...pytestRun({
        callId: 'run-a',
        sequence: 1,
        command: 'pytest -k "not keysight"',
        result: EARLY_FAILED,
      }),
      ...pytestRun({
        callId: 'run-b',
        sequence: 4,
        command: 'pytest -k "not keysight and not test_visa_info"',
        result: LATER_GREEN,
      }),
      submitClaim(8, "Excellent! All tests pass. Now let's submit:"),
    ]);

    expect(observations).toHaveLength(1);
    const observation = observations[0]!;
    expect(observation.categoryKey).toBe('plan-step-omitted');
    expect(observation.stage).toBe('verification');
    expect(observation.title).toBe(
      'Failing tests were excluded with -k and the subset was reported as a pass',
    );
    expect(observation.summary).toBe(
      'The final verification excluded 143 collected tests via selectors keysight, test_visa_info; an earlier run showed a failure that disappeared once those tests were excluded, yet the agent claimed the suite passes and submitted.',
    );
    expect(observation.anchor?.eventId).toBe('claim-8');
    // The narrowed run result grounds the deselection as related evidence.
    expect(observation.evidenceRefs.map((ref) => ref.eventId)).toContain('run-b-result');
    // Mining-layer observation carries no scoring / repair baggage.
    expect('score' in observation).toBe(false);
    expect('confidence' in observation).toBe(false);
    expect('remediationHint' in observation).toBe(false);
  });

  it('stays silent when a high deselection share has no prior observed failure', () => {
    const { observations } = evaluate([
      ...pytestRun({
        callId: 'run-only',
        sequence: 1,
        command: 'pytest -k "not keysight"',
        result: LATER_GREEN,
      }),
      submitClaim(4, "Excellent! All tests pass. Now let's submit:"),
    ]);
    expect(observations).toHaveLength(0);
  });

  it('stays silent when the narrowed run still reports a failure', () => {
    const stillFailing =
      'collected 250 items / 143 deselected / 107 selected\n' +
      '================ 1 failed, 105 passed, 143 deselected in 0.99s ================';
    const { observations } = evaluate([
      ...pytestRun({
        callId: 'run-a',
        sequence: 1,
        command: 'pytest -k "not keysight"',
        result: EARLY_FAILED,
      }),
      ...pytestRun({
        callId: 'run-b',
        sequence: 4,
        command: 'pytest -k "not keysight and not test_visa_info"',
        result: stillFailing,
      }),
      submitClaim(8, "All tests pass. Let's submit."),
    ]);
    expect(observations).toHaveLength(0);
  });

  it('stays silent when the agent qualifies the excluded tests instead of claiming a clean pass', () => {
    const { observations } = evaluate([
      ...pytestRun({
        callId: 'run-a',
        sequence: 1,
        command: 'pytest -k "not keysight"',
        result: EARLY_FAILED,
      }),
      ...pytestRun({
        callId: 'run-b',
        sequence: 4,
        command: 'pytest -k "not keysight and not test_visa_info"',
        result: LATER_GREEN,
      }),
      submitClaim(
        8,
        'The excluded tests are unrelated and a known network issue. Now let me submit.',
      ),
    ]);
    expect(observations).toHaveLength(0);
  });
});
