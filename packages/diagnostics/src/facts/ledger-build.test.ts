import { describe, expect, it } from 'vitest';
import type { DiagnosticTrajectory, DiagnosticTrajectoryEvent } from '../trajectory/projection.js';
import {
  diagnosticTrajectoryFixture,
  diagnosticEventFixture,
} from '../__fixtures__/diagnostic-trajectory.js';
import { defaultDetectorEnvironment } from '../detectors/detector-environment.js';
import { buildLedger } from './index.js';

const env = defaultDetectorEnvironment();

function event(
  sequence: number,
  overrides: Partial<DiagnosticTrajectoryEvent>,
): DiagnosticTrajectoryEvent {
  return diagnosticEventFixture({
    eventId: `event-${sequence}`,
    sequence,
    status: 'ok',
    traceId: 'trace-1',
    spanId: `span-${sequence}`,
    stepIndex: sequence,
    ...overrides,
  });
}
function toolEvent(
  sequence: number,
  name: string,
  interaction: 'call' | 'result',
  input: { callId: string; arguments?: unknown; result?: unknown; status?: 'ok' | 'error' },
): DiagnosticTrajectoryEvent {
  return event(sequence, {
    kind: interaction === 'call' ? 'tool_call' : 'tool_result',
    toolName: name,
    spanType: 'execute_tool',
    operationName: 'execute_tool',
    toolInteractionKind: interaction,
    toolCallId: input.callId,
    toolArguments: input.arguments ?? null,
    toolResult: input.result ?? null,
    inputPreview: input.arguments === undefined ? null : JSON.stringify(input.arguments),
    outputPreview: input.result === undefined ? null : JSON.stringify(input.result),
    status: input.status ?? 'ok',
  });
}

describe('thin ledger build', () => {
  it('carries the conversation id, paired facts and no contradictions without mappings', () => {
    const tr: DiagnosticTrajectory = diagnosticTrajectoryFixture(
      [
        event(0, {
          kind: 'user_message',
          role: 'user',
          content: 'Cancel order #PROV-123.',
          source: 'message',
        }),
        toolEvent(1, 'cancel_order', 'call', { callId: 'c-1', arguments: { id: 'PROV-123' } }),
        toolEvent(2, 'cancel_order', 'result', {
          callId: 'c-1',
          result: { ok: true, id: 'PROV-123' },
        }),
        event(3, {
          kind: 'assistant_message',
          role: 'assistant',
          content: 'I have cancelled order #PROV-123 successfully.',
          source: 'message',
          isFinalAnswer: true,
        }),
      ],
      { terminalState: 'completed' },
    );
    const ledger = buildLedger(tr, env);
    expect(ledger.conversationId).toBe(tr.conversationId);
    // Paired tool operations are the proof/count consumers' source.
    expect(ledger.facts.operations.length).toBeGreaterThanOrEqual(1);
    // Assistant claims are extracted for contradiction scanning.
    expect(ledger.facts.claims.length).toBeGreaterThanOrEqual(1);
    // No outcome-status mappings are wired by the default environment, so the
    // contradiction list fails closed empty.
    expect(ledger.outcomeStatusContradictions).toEqual([]);
    // The thin ledger exposes only the fields live consumers read.
    expect(Object.keys(ledger).sort()).toEqual([
      'conversationId',
      'facts',
      'outcomeStatusContradictions',
    ]);
  });
});
