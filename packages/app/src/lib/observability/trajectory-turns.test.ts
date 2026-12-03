import { describe, expect, it } from 'vitest';
import type {
  ConversationTrajectoryStep,
  ConversationTrajectoryTurn,
} from '@provon/observability/conversation/trajectory-read-model';
import {
  findAnchorTrajectoryStep,
  findTrajectoryStepIndex,
  flattenTrajectorySteps,
  sortTrajectoryTurns,
} from './trajectory-turns';

function step(
  traceId: string,
  spanId: string,
  startedAt: number,
  operationSpanIds: string[] = [],
): ConversationTrajectoryStep {
  return {
    step_number: 1,
    model_call: {
      trace_id: traceId,
      span_id: spanId,
      parent_span_id: null,
      operation_name: 'chat',
      status: 'ok',
      started_at: startedAt,
      finished_at: startedAt + 1,
      latency_ms: 1,
      model_id: 'test-model',
      provider: 'test-provider',
      input_tokens: 0,
      output_tokens: 0,
      total_tokens: 0,
      total_cost_usd: 0,
    },
    input_messages: [],
    output_messages: [],
    operations: operationSpanIds.map((operationSpanId) => ({
      span_id: operationSpanId,
      parent_span_id: spanId,
      name: operationSpanId,
      status: 'OK',
      started_at: startedAt,
      finished_at: startedAt + 1,
      latency_ms: 1,
      span_type: 'execute_tool',
      operation_name: 'execute_tool',
      agent_id: null,
      agent_name: null,
      workflow_name: null,
      model_id: null,
      provider: null,
      tool_name: 'tool',
      tool_call_id: null,
      argumentsByteSize: 0,
      resultByteSize: 0,
    })),
  };
}

describe('trajectory turns', () => {
  const turns: ConversationTrajectoryTurn[] = [
    {
      turn_number: 2,
      steps: [
        { ...step('trace-b', 'step-b2', 30), step_number: 2 },
        { ...step('trace-b', 'step-b1', 20), step_number: 1 },
      ],
    },
    { turn_number: 1, steps: [{ ...step('trace-a', 'step-a1', 10), step_number: 1 }] },
  ];

  it('sorts turns and their steps chronologically across traces', () => {
    expect(
      sortTrajectoryTurns(turns).map((turn) => turn.steps.map((item) => item.model_call.span_id)),
    ).toEqual([['step-a1'], ['step-b1', 'step-b2']]);
  });

  it('flattens turns for adjacent-step keyboard navigation', () => {
    expect(flattenTrajectorySteps(turns).map((item) => item.model_call.span_id)).toEqual([
      'step-a1',
      'step-b1',
      'step-b2',
    ]);
  });

  it('uses trace plus span as the exact selected step identity', () => {
    expect(findTrajectoryStepIndex(turns, 'trace-b', 'step-b1')).toBe(1);
    expect(findTrajectoryStepIndex(turns, 'trace-b', 'step-b2')).toBe(2);
  });

  it('resolves an attributed operation to its owning step', () => {
    const withTool = [
      { turn_number: 1, steps: [{ ...step('trace-1', 'step-1', 10, ['tool-1']), step_number: 1 }] },
    ];
    expect(findTrajectoryStepIndex(withTool, 'trace-1', 'tool-1')).toBe(0);
  });

  it('selects an exact route step before the anchor trace fallback', () => {
    expect(findAnchorTrajectoryStep(turns, 'trace-b', 'step-b1')?.model_call.span_id).toBe(
      'step-b1',
    );
    // Without an explicit spanId the anchor is the first (oldest) step of
    // the trace — opening a trace starts at its beginning.
    expect(findAnchorTrajectoryStep(turns, 'trace-b', null)?.model_call.span_id).toBe('step-b1');
  });
});
