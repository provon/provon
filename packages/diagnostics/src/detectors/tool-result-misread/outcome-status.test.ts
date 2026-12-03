import { describe, expect, it } from 'vitest';
import { buildLedger } from '../../facts/ledger.js';
import {
  assistantMessage,
  makeDetectorInput,
  toolCall,
  toolResult,
} from '../__fixtures__/trajectory-events.js';
import type { DetectorContext } from '../index.js';
import { outcomeStatusDetector } from './outcome-status.js';

function run() {
  const input = makeDetectorInput(
    [
      toolCall(1, 'get_order', { order_id: 'w1' }, 'call-1'),
      toolResult(2, 'get_order', { order_id: 'w1', status: 'processed' }, undefined, 'call-1'),
      assistantMessage(3, 'Order w1 has been delivered.'),
    ],
    { finalAnswer: 'Order w1 has been delivered.' },
  );
  const env = {
    ...input.env,
    toolBehavior: {
      ...input.env.toolBehavior,
      outcomeStatusMappings: [
        {
          readerToolNames: ['get_order'],
          entityArg: 'order_id',
          statusField: 'status',
          terminalWords: ['delivered'],
        },
      ],
    },
  };
  const ledger = buildLedger(input.trajectory, env);
  const ctx: DetectorContext = {
    trajectory: input.trajectory,
    ledger,
    env,
    cue: () => undefined,
  };
  return outcomeStatusDetector.evaluate(ctx);
}

describe('outcomeStatusDetector', () => {
  it('closes a status-field observation when the claim asserts a terminal value the read contradicts', () => {
    const observations = run();
    expect(observations).toHaveLength(1);
    const obs = observations[0]!;
    expect(obs.categoryKey).toBe('tool-result-misread');
    expect(obs.title).toContain('w1 delivered');
    expect(obs.summary).toContain('"processed"');
    expect(obs.assertion).toMatchObject({
      kind: 'event_field',
      path: ['status'],
      relation: 'not_equals',
      expected: 'delivered',
    });
  });
});
