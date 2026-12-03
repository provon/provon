import { describe, expect, it } from 'vitest';
import type { DiagnosticTrajectoryEvent } from '../../trajectory/projection.js';
import { buildLedger } from '../../facts/ledger.js';
import { defaultDetectorEnvironment } from '../detector-environment.js';
import { makeConversation } from '../__fixtures__/conversation-input.js';
import type { DetectorContext } from '../index.js';
import { environmentOutcomeDetector } from './env-outcome.js';

function terminalOperation(args: {
  callId: string;
  toolName: string;
  callArguments: Record<string, unknown>;
  result: Record<string, unknown>;
}): Array<Partial<DiagnosticTrajectoryEvent> & { content: string }> {
  return [
    {
      eventId: `event-${args.callId}-call`,
      kind: 'tool_call',
      sequence: 1,
      toolName: args.toolName,
      toolCallId: args.callId,
      toolArguments: args.callArguments,
      content: `invoke ${args.toolName}`,
    },
    {
      eventId: `event-${args.callId}-result`,
      kind: 'tool_result',
      sequence: 2,
      toolName: args.toolName,
      toolCallId: args.callId,
      toolResult: args.result,
      content: JSON.stringify(args.result),
    },
  ];
}

function run(events: Parameters<typeof makeConversation>[1]) {
  const conversation = makeConversation(null, events);
  const env = defaultDetectorEnvironment();
  const ctx: DetectorContext = {
    trajectory: conversation,
    ledger: buildLedger(conversation, env),
    env,
    cue: () => undefined,
  };
  return { conversation, observations: environmentOutcomeDetector.evaluate(ctx) };
}

describe('environmentOutcomeDetector', () => {
  it('closes an unsupported-claim observation when a success claim contradicts reward=0', () => {
    const { observations } = run(
      terminalOperation({
        callId: 'term-1',
        toolName: 'android_terminate',
        callArguments: { goal_status: 'success' },
        result: { terminal: true, reward: 0 },
      }),
    );
    expect(observations).toHaveLength(1);
    const observation = observations[0]!;
    expect(observation.categoryKey).toBe('unsupported-claim');
    expect(observation.stage).toBe('final-answer');
    expect(observation.assertion).toMatchObject({
      kind: 'event_field',
      path: ['reward'],
      relation: 'equals',
      expected: 0,
    });
    expect(observation.remediationHint).toBeUndefined();
    expect(observation.score).toBeUndefined();
    expect(observation.evidenceRefs.map((ref) => ref.eventId)).toEqual([
      'event-term-1-call',
      'event-term-1-result',
    ]);
  });

  it('stays silent for a bare failed verdict with no success claim', () => {
    const { observations } = run(
      terminalOperation({
        callId: 'term-2',
        toolName: 'some_reader',
        callArguments: { query: 'x' },
        result: { reward: 0 },
      }),
    );
    expect(observations).toHaveLength(0);
  });

  it.each([
    { result: { terminal: true, success: false }, path: ['success'], expected: false },
    { result: { terminal: true, passed: false }, path: ['passed'], expected: false },
    { result: { terminal: true, final_score: 0 }, path: ['final_score'], expected: 0 },
    { result: { terminal: true, score: 0 }, path: ['score'], expected: 0 },
  ] as const)(
    'closes on the structured $path[0] verdict contradicting the success claim',
    ({ result, path, expected }) => {
      const { observations } = run(
        terminalOperation({
          callId: 'term-3',
          toolName: 'android_terminate',
          callArguments: { goal_status: 'success' },
          result,
        }),
      );
      expect(observations).toHaveLength(1);
      expect(observations[0]!.assertion).toMatchObject({
        kind: 'event_field',
        path,
        relation: 'equals',
        expected,
      });
      expect(observations[0]!.summary).toContain(String(path[0]));
    },
  );

  it('stays silent when the structured verdict passed despite the success claim', () => {
    const { observations } = run(
      terminalOperation({
        callId: 'term-4',
        toolName: 'android_terminate',
        callArguments: { goal_status: 'success' },
        result: { terminal: true, reward: 1 },
      }),
    );
    expect(observations).toHaveLength(0);
  });
});
