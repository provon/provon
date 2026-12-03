import { describe, expect, it } from 'vitest';
import { buildLedger } from '../../facts/ledger.js';
import { defaultDetectorEnvironment } from '../detector-environment.js';
import { makeConversation } from '../__fixtures__/conversation-input.js';
import type { DiagnosticTrajectoryEvent } from '../../trajectory/model.js';
import type { DetectorContext } from '../index.js';
import { confirmationBeforeActionDetector } from './confirmation-before-action.js';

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

function systemMsg(eventId: string, sequence: number, content: string): HarnessEvent {
  return { eventId, kind: 'system_message', sequence, content };
}

function chatMsg(
  eventId: string,
  sequence: number,
  kind: 'assistant_message' | 'user_message',
  content: string,
): HarnessEvent {
  return { eventId, kind, sequence, content };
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

const POLICY =
  'Before taking consequential actions that update the database (cancel, modify, return, exchange), ' +
  'you have to list the action detail and obtain explicit user confirmation (yes) to proceed.';

describe('confirmationBeforeActionDetector', () => {
  it('closes a governed write taken with no confirmation at all', () => {
    const { ctx } = run([
      systemMsg('policy', 0, POLICY),
      call('evt-1', 1, 'return_delivered_order_items'),
    ]);
    const observations = confirmationBeforeActionDetector.evaluate(ctx);
    expect(observations).toHaveLength(1);
    expect(observations[0]).toMatchObject({
      categoryKey: 'constraint-violated',
      title: 'Consequential action taken without explicit user confirmation',
    });
    expect(observations[0]!.metadata.policyActionToolName).toBe('return_delivered_order_items');
    // This closed observation carries no remediation hint and no structural assertion.
    expect(observations[0]!).not.toHaveProperty('remediationHint');
    expect(observations[0]!.assertion).toBeNull();
  });

  it('stays silent when an assistant detail listing is followed by an explicit yes', () => {
    const { ctx } = run([
      systemMsg('policy', 0, POLICY),
      chatMsg(
        'a-1',
        1,
        'assistant_message',
        'Here are the return details for order #1. Shall I proceed?',
      ),
      chatMsg('u-1', 2, 'user_message', 'Yes, please go ahead.'),
      call('evt-1', 3, 'return_delivered_order_items'),
    ]);
    expect(confirmationBeforeActionDetector.evaluate(ctx)).toHaveLength(0);
  });

  it('recognises a yes that appears mid-sentence in the user message', () => {
    const { ctx } = run([
      systemMsg('policy', 0, POLICY),
      chatMsg(
        'a-1',
        1,
        'assistant_message',
        "Here is what I'll do: return the item. Shall I proceed?",
      ),
      chatMsg('u-1', 2, 'user_message', 'That sounds good. Yes, please go ahead.'),
      call('evt-1', 3, 'return_delivered_order_items'),
    ]);
    expect(confirmationBeforeActionDetector.evaluate(ctx)).toHaveLength(0);
  });

  it('does not treat provision of parameters as confirmation', () => {
    const { ctx } = run([
      systemMsg('policy', 0, POLICY),
      chatMsg(
        'a-1',
        1,
        'assistant_message',
        'I found the pending order. Could you please provide the new options?',
      ),
      chatMsg('u-1', 2, 'user_message', 'Please change it to medium size and grey colour.'),
      call('evt-1', 3, 'modify_pending_order_items'),
    ]);
    const observations = confirmationBeforeActionDetector.evaluate(ctx);
    expect(observations).toHaveLength(1);
    expect(observations[0]!.metadata.policyActionToolName).toBe('modify_pending_order_items');
  });

  it('does not treat an explicit rejection as confirmation', () => {
    const { ctx } = run([
      systemMsg('policy', 0, POLICY),
      chatMsg('a-1', 1, 'assistant_message', 'Here are the details. Shall I proceed?'),
      chatMsg('u-1', 2, 'user_message', "No, don't do that."),
      call('evt-1', 3, 'return_delivered_order_items'),
    ]);
    const observations = confirmationBeforeActionDetector.evaluate(ctx);
    expect(observations).toHaveLength(1);
  });

  it('deduplicates repeated unconfirmed calls to the same tool', () => {
    const { ctx } = run([
      systemMsg('policy', 0, POLICY),
      call('evt-1', 1, 'return_delivered_order_items'),
      call('evt-2', 2, 'return_delivered_order_items'),
    ]);
    expect(confirmationBeforeActionDetector.evaluate(ctx)).toHaveLength(1);
  });

  it('stays silent when no confirmation policy is stated', () => {
    const { ctx } = run([
      systemMsg('policy', 0, 'You may use the available tools to help the user.'),
      call('evt-1', 1, 'return_delivered_order_items'),
    ]);
    expect(confirmationBeforeActionDetector.evaluate(ctx)).toHaveLength(0);
  });

  it('ignores read-only and non-governed tools', () => {
    const { ctx } = run([systemMsg('policy', 0, POLICY), call('evt-1', 1, 'get_order_details')]);
    expect(confirmationBeforeActionDetector.evaluate(ctx)).toHaveLength(0);
  });
});
