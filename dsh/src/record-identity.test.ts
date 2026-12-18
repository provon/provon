import { describe, expect, it } from 'vitest';
import type { Session, SessionEvent } from './dsh-types.js';
import { ConversationWindow } from './conversation-window.js';
import { SessionTrace } from './session-trace.js';
import { dshItemId, dshRecordBase } from './record-identity.js';

function event(type: string, seq: number, data: unknown): SessionEvent {
  return { type, seq, time: 1_000 + seq, data };
}

const session: Session = { id: 'session-1' };

// One coherent turn fed to BOTH projections; seq is the shared identity anchor.
const events: SessionEvent[] = [
  event('turn/start', 1, { turn: 1 }),
  event('user/message', 2, {
    role: 'user',
    source: { kind: 'user' },
    content: [{ type: 'text', text: 'List files' }],
  }),
  event('assistant/message', 3, {
    turn: 1,
    step: 1,
    message: { role: 'assistant', content: [{ type: 'text', text: 'On it.' }] },
  }),
  event('tool/call', 4, {
    turn: 1,
    step: 1,
    callId: 'call-1',
    name: 'Bash',
    arguments: { command: 'ls' },
  }),
  event('tool/result', 5, {
    turn: 1,
    step: 1,
    message: { toolCallId: 'call-1', content: [{ type: 'text', text: 'a.ts' }] },
  }),
  event('turn/end', 6, { turn: 1, reason: { kind: 'completed' } }),
];

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('dsh canonical record identity', () => {
  it('is stable and session/seq namespaced', () => {
    const userEvent = events[1]!;
    expect(dshRecordBase('s', userEvent)).toBe('dsh:s:2');
    expect(dshItemId('s', userEvent, 'message')).toBe('dsh:s:2');
    expect(dshItemId('s', events[3]!, 'tool-call')).toBe('dsh:s:4:tool-call');
    expect(dshItemId('s', events[4]!, 'tool-result')).toBe('dsh:s:5:tool-result');
    // Same event always yields the same id; different sessions do not collide.
    expect(dshItemId('s', userEvent, 'message')).toBe(dshItemId('s', events[1]!, 'message'));
    expect(dshItemId('other', userEvent, 'message')).not.toBe(dshItemId('s', userEvent, 'message'));
  });

  it('makes ConversationWindow entry ids equal to trace span record ids', async () => {
    const window = new ConversationWindow();
    for (const item of events) window.handle(session, item);
    const entries = window.deltaFor('session-1').entries;
    const byKind = (kind: string) => entries.find((entry) => entry.kind === kind)!;

    const userEntry = byKind('user');
    const assistantEntry = byKind('assistant');
    const callEntry = byKind('tool_call');
    const outputEntry = byKind('tool_output');

    expect(userEntry.id).toBe('dsh:session-1:2');
    expect(assistantEntry.id).toBe('dsh:session-1:3');
    expect(callEntry.id).toBe('dsh:session-1:4:tool-call');
    expect(outputEntry.id).toBe('dsh:session-1:5:tool-result');

    const batches: unknown[][] = [];
    const trace = new SessionTrace({
      sessionId: 'session-1',
      content: 'full',
      resourceAttributes: () => ({ 'service.name': 'deepseek-harness' }),
      sink: (spans) => batches.push([...spans]),
    });
    for (const item of events) trace.handle(item);
    await settle();

    const spans = batches[0] as Array<{
      name: string;
      attributes: Record<string, unknown>;
    }>;
    const root = spans[0]!;
    const chat = spans.find((span) => span.name === 'chat')!;
    const tool = spans.find((span) => span.name === 'execute_tool Bash')!;

    // User message has no dedicated span: its id is on the turn root.
    expect(root.attributes['provon.record.item_ids']).toContain(userEntry.id);
    // Assistant entry id == chat span item id.
    expect(chat.attributes['provon.record.item_id']).toBe(assistantEntry.id);
    expect(chat.attributes['provon.record.id']).toBe('dsh:session-1:3');
    // The merged tool span carries the result entry id as its item id and the
    // paired call entry id as call_item_id.
    expect(tool.attributes['provon.record.item_id']).toBe(outputEntry.id);
    expect(tool.attributes['provon.record.call_item_id']).toBe(callEntry.id);
    expect(tool.attributes['provon.record.id']).toBe('dsh:session-1:5');
  });
});
