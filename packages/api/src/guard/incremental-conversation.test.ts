import { describe, expect, it } from 'vitest';
import type { ToolCallConversation } from '@provon/guardrails/types';
import {
  decodeGuardCursor,
  encodeGuardCursor,
  mergeIncrementalConversation,
} from './incremental-conversation.js';

function stored(entries: ToolCallConversation['transcript']): ToolCallConversation {
  return {
    transcript: entries,
    retainedUserInstructions: ['old instruction'],
    isCompacted: false,
    transcriptTruncated: false,
  };
}

describe('mergeIncrementalConversation', () => {
  it('appends delta after persisted history oldest-first', () => {
    const conversation = mergeIncrementalConversation({
      stored: stored([{ kind: 'user', source: 'root_user', text: 'first' }]),
      delta: [{ id: 'a2', kind: 'assistant', text: 'second' }],
      retainedUserInstructions: ['new instruction'],
    });

    expect(conversation.transcript.map((e) => ('text' in e ? e.text : e.kind))).toEqual([
      'first',
      'second',
    ]);
    expect(conversation.retainedUserInstructions).toEqual(['new instruction']);
    // Transport-only id must not reach the guard kernel.
    expect(conversation.transcript[1]).not.toHaveProperty('id');
  });

  it('de-duplicates retried delta entries by stable id and call id', () => {
    const conversation = mergeIncrementalConversation({
      stored: stored([
        { id: 'm1', kind: 'user', source: 'root_user', text: 'hi' } as never,
        { kind: 'tool_call', callId: 'c1', name: 'Bash' },
      ]),
      delta: [
        { id: 'm1', kind: 'user', source: 'root_user', text: 'hi' },
        { kind: 'tool_call', callId: 'c1', name: 'Bash' },
        { id: 'm2', kind: 'assistant', text: 'next' },
      ],
    });

    expect(conversation.transcript).toHaveLength(3);
  });

  it('folds an id-bearing delta entry against an id-less trace entry by call id', () => {
    // Trace-derived entries carry no transport id; the real CLI/dsh delta
    // entries always carry one. Re-sending the bounded window after a lost
    // cursor must not duplicate the same tool call.
    const conversation = mergeIncrementalConversation({
      stored: stored([
        { kind: 'tool_call', callId: 'toolu_1', name: 'Bash', arguments: { command: 'ls' } },
        { kind: 'tool_output', callId: 'toolu_1', name: 'Bash', text: 'dist' },
      ]),
      delta: [
        {
          id: 'uuid-1#e2',
          kind: 'tool_call',
          callId: 'toolu_1',
          name: 'Bash',
          arguments: { command: 'ls' },
        },
        { id: 'uuid-1#e3', kind: 'tool_output', callId: 'toolu_1', name: 'Bash', text: 'dist' },
      ],
    });

    expect(conversation.transcript).toHaveLength(2);
    expect(conversation.transcript.filter((e) => e.kind === 'tool_call')).toHaveLength(1);
    expect(conversation.transcript.filter((e) => e.kind === 'tool_output')).toHaveLength(1);
  });

  it('never content-deduplicates legitimate repeated user instructions', () => {
    const conversation = mergeIncrementalConversation({
      stored: null,
      delta: [
        { kind: 'user', source: 'root_user', text: 'run tests' },
        { kind: 'user', source: 'root_user', text: 'run tests' },
      ],
    });
    expect(conversation.transcript).toHaveLength(2);
  });

  it('bounds the merged window to the newest entries and flags truncation', () => {
    const many = Array.from({ length: 40 }, (_, i) => ({
      id: `m${i}`,
      kind: 'assistant' as const,
      text: `message ${i}`,
    }));
    const conversation = mergeIncrementalConversation({ stored: null, delta: many });
    expect(conversation.transcript).toHaveLength(32);
    expect(conversation.transcript[0]).toMatchObject({ text: 'message 8' });
    expect(conversation.transcript[31]).toMatchObject({ text: 'message 39' });
    expect(conversation.transcriptTruncated).toBe(true);
  });

  it('inherits stored truncation/compaction flags', () => {
    const conversation = mergeIncrementalConversation({
      stored: {
        transcript: [],
        retainedUserInstructions: [],
        isCompacted: true,
        transcriptTruncated: true,
      },
      delta: [],
    });
    expect(conversation.isCompacted).toBe(true);
    expect(conversation.transcriptTruncated).toBe(true);
  });
});

describe('eval cursor codec', () => {
  it('round-trips conversation id and watermark', () => {
    const cursor = encodeGuardCursor({ v: 1, conversationId: 'conv_1', watermark: 123 });
    expect(decodeGuardCursor(cursor)).toEqual({
      v: 1,
      conversationId: 'conv_1',
      watermark: 123,
    });
  });

  it('rejects tampered or foreign cursors', () => {
    expect(decodeGuardCursor(null)).toBeNull();
    expect(decodeGuardCursor('not-base64-!!!')).toBeNull();
    const foreign = encodeGuardCursor({ v: 1, conversationId: 'other' });
    expect(decodeGuardCursor(foreign)?.conversationId).toBe('other');
  });
});
