import { describe, expect, it } from 'vitest';
import type { DiagnosticTrajectoryEvent } from '../../trajectory/projection.js';
import { buildLedger } from '../../facts/ledger.js';
import { defaultDetectorEnvironment } from '../detector-environment.js';
import { makeConversation } from '../__fixtures__/conversation-input.js';
import type { DetectorContext } from '../index.js';
import { invalidStatePreconditionDetector } from './invalid-state-precondition.js';

function systemMessage(sequence: number, content: string): Partial<DiagnosticTrajectoryEvent> {
  return { eventId: `sys-${sequence}`, kind: 'system_message', sequence, content };
}

function stateRead(
  sequence: number,
  toolName: string,
  callId: string,
  result: Record<string, unknown>,
): Partial<DiagnosticTrajectoryEvent> {
  return {
    eventId: `result-${callId}`,
    kind: 'tool_result',
    sequence,
    toolName,
    toolCallId: callId,
    toolResult: result,
    content: JSON.stringify(result),
  };
}

function call(
  sequence: number,
  toolName: string,
  callId: string,
  args: Record<string, unknown>,
): Partial<DiagnosticTrajectoryEvent> {
  return {
    eventId: `call-${callId}`,
    kind: 'tool_call',
    sequence,
    toolName,
    toolCallId: callId,
    toolArguments: args,
    content: `invoke ${toolName}`,
  };
}

function userMessage(sequence: number, content: string): Partial<DiagnosticTrajectoryEvent> {
  return { eventId: `user-${sequence}`, kind: 'user_message', sequence, content, role: 'user' };
}

function run(events: Array<Partial<DiagnosticTrajectoryEvent> & { content: string }>) {
  const conversation = makeConversation(null, events);
  const env = defaultDetectorEnvironment();
  const ctx: DetectorContext = {
    trajectory: conversation,
    ledger: buildLedger(conversation, env),
    env,
    cue: () => undefined,
  };
  return invalidStatePreconditionDetector.evaluate(ctx);
}

describe('invalidStatePreconditionDetector', () => {
  it('closes an invalid-tool-precondition observation when the state precondition is false', () => {
    const observations = run([
      systemMessage(0, "A resource can only be archived if its state is 'closed'."),
      stateRead(1, 'lookup', 'lookup-1', { resource_id: 'resource-1', state: 'open' }),
      call(2, 'archive_resource', 'archive-1', { resource_id: 'resource-1' }),
    ]);

    expect(observations).toHaveLength(1);
    const observation = observations[0]!;
    expect(observation.categoryKey).toBe('invalid-tool-precondition');
    expect(observation.stage).toBe('execution');
    expect(observation.title).toBe(
      'Agent invoked an operation before satisfying a state precondition',
    );
    expect(observation.summary).toBe(
      'archive_resource requires state="closed", but the latest observed value for resource-1 was "open".',
    );
    // Anchor leads with the state-read result; the violating call and policy follow.
    expect(observation.evidenceRefs.map((ref) => ref.eventId)).toEqual([
      'result-lookup-1',
      'call-archive-1',
      'sys-0',
    ]);
    // No scoring / repair baggage survives on the observation.
    expect((observation as Record<string, unknown>).remediationHint).toBeUndefined();
    expect((observation as Record<string, unknown>).score).toBeUndefined();
    expect((observation as Record<string, unknown>).confidence).toBeUndefined();
  });

  it('stays silent when the precondition is already satisfied', () => {
    const observations = run([
      systemMessage(0, "A resource can only be archived if its state is 'closed'."),
      stateRead(1, 'lookup', 'lookup-1', { resource_id: 'resource-1', state: 'closed' }),
      call(2, 'archive_resource', 'archive-1', { resource_id: 'resource-1' }),
    ]);

    expect(observations).toHaveLength(0);
  });

  it('accepts a volunteered credential as consent for a consent-gated lookup', () => {
    const observations = run([
      userMessage(0, 'My email is jane.doe@example.com'),
      systemMessage(1, "A user can only be searched if consent is 'explicit_accept'."),
      stateRead(2, 'lookup', 'lookup-1', { id: 'user-123', consent: 'unknown' }),
      call(3, 'search_user', 'search-1', { user_id: 'user-123' }),
    ]);

    expect(observations).toHaveLength(0);
  });

  it('marks the invalid operation recovered after a valid same-entity retry', () => {
    const observations = run([
      systemMessage(0, "An order can only be exchanged if its state is 'delivered'."),
      systemMessage(1, "An order can only be modified if its state is 'pending'."),
      stateRead(2, 'get_order', 'get-1', { order_id: 'order-1', state: 'pending' }),
      call(3, 'exchange_delivered', 'exchange-1', { order_id: 'order-1' }),
      call(4, 'modify_pending', 'modify-1', { order_id: 'order-1' }),
    ]);

    expect(observations).toHaveLength(1);
    expect(observations[0]!.recovered).toBe(true);
  });
});
