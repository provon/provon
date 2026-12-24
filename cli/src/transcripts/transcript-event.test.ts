import { describe, expect, it } from 'vitest';
import { parseClaudeCodeJsonlTranscript } from './claude-code.js';
import { parseCodexJsonlTranscript } from './codex.js';
import { parsePiTranscript } from './pi.js';
import { normalizeTranscriptEvents } from './transcript-event.js';
import type { AgentTranscriptEvent } from './transcript.js';

describe('transcript event cross-adapter conformance', () => {
  it('normalizes shared message fields identically across source formats', () => {
    const filePath = '/tmp/session.jsonl';
    const sharedUser = {
      userId: 'user-1',
      userEmail: 'user@example.com',
      userFullName: 'Example User',
      userName: 'example',
      userHash: 'hash-1',
      userRoles: ['developer'],
    };
    const claude = parseClaudeCodeJsonlTranscript({
      filePath,
      text: JSON.stringify({
        type: 'assistant',
        uuid: 'response-1',
        parentUuid: null,
        timestamp: 1_784_937_602,
        requestId: 'request-1',
        ...sharedUser,
        message: {
          id: 'response-1',
          role: 'assistant',
          model: 'shared-model',
          content: 'token sk-test-secret-token-123456',
          usage: { input_tokens: 11, output_tokens: 7 },
        },
      }),
    });
    const codex = parseCodexJsonlTranscript({
      filePath,
      text: JSON.stringify({
        type: 'event_msg',
        timestamp: 1_784_937_602,
        request_id: 'request-1',
        payload: {
          type: 'agent_message',
          id: 'response-1',
          model: 'shared-model',
          message: 'token sk-test-secret-token-123456',
          usage: { input_tokens: 11, output_tokens: 7 },
          ...sharedUser,
        },
      }),
    });
    const pi = parsePiTranscript({
      filePath,
      text: JSON.stringify({
        type: 'message',
        id: 'response-1',
        parentId: null,
        timestamp: 1_784_937_602,
        requestId: 'request-1',
        ...sharedUser,
        message: {
          role: 'assistant',
          model: 'shared-model',
          responseId: 'response-1',
          content: 'token sk-test-secret-token-123456',
          usage: { input_tokens: 11, output_tokens: 7 },
        },
      }),
    });

    const transcriptEvents = [claude, codex, pi].map((transcript) => transcript.events[0]);

    expect(transcriptEvents).toHaveLength(3);
    expect(transcriptEvents[0]).toEqual(transcriptEvents[1]);
    expect(transcriptEvents[1]).toEqual(transcriptEvents[2]);
    expect(transcriptEvents[0]).toEqual({
      id: 'response-1',
      recordKey: 'response-1',
      parentId: null,
      kind: 'message',
      lifecycleType: null,
      role: 'assistant',
      timestampMs: 1_784_937_602_000,
      text: 'token [REDACTED]',
      toolName: null,
      toolCallId: null,
      toolArguments: null,
      toolResult: null,
      status: 'unset',
      model: 'shared-model',
      requestId: 'request-1',
      cwd: null,
      version: null,
      location: { path: filePath, line: 1 },
      attributes: {
        'gen_ai.response.id': 'response-1',
        'user.id': 'user-1',
        'user.email': 'user@example.com',
        'user.full_name': 'Example User',
        'user.name': 'example',
        'user.hash': 'hash-1',
        'user.roles': ['developer'],
      },
      usage: { inputTokens: 11, outputTokens: 7 },
    });
  });
});

describe('transcript event timestamp normalization', () => {
  function eventWithTime(id: string, timestampMs: number | null): AgentTranscriptEvent {
    return {
      id,
      recordKey: id,
      parentId: null,
      kind: 'message',
      lifecycleType: null,
      role: 'user',
      timestampMs,
      text: id,
      toolName: null,
      toolCallId: null,
      toolArguments: null,
      toolResult: null,
      status: 'unset',
      model: null,
      requestId: null,
      cwd: null,
      version: null,
      location: {},
      attributes: {},
      usage: {},
    };
  }

  it('synthesizes ordered positive times around a known timestamp', () => {
    const known = Date.parse('2026-12-24T00:00:00.000Z');
    const normalized = normalizeTranscriptEvents(
      [
        eventWithTime('a', null),
        eventWithTime('b', known),
        eventWithTime('c', null),
        eventWithTime('d', null),
      ],
      { fallbackTimestampMs: 1_900_000_000_000 },
    );
    expect(normalized.events.map((event) => event.timestampMs)).toEqual([
      known - 1,
      known,
      known + 1,
      known + 2,
    ]);
    expect(normalized.startedAtMs).toBe(known - 1);
    expect(normalized.endedAtMs).toBe(known + 2);
  });

  it('uses the supplied clock when no event carries a timestamp', () => {
    const normalized = normalizeTranscriptEvents(
      [eventWithTime('a', null), eventWithTime('b', 0)],
      { fallbackTimestampMs: 1_900_000_000_000 },
    );
    expect(normalized.events.map((event) => event.timestampMs)).toEqual([
      1_900_000_000_000, 1_900_000_000_001,
    ]);
    expect(normalized.startedAtMs).toBe(1_900_000_000_000);
    expect(normalized.endedAtMs).toBe(1_900_000_000_001);
  });

  it('uses a deterministic fallback when no clock is supplied', () => {
    const events = [eventWithTime('a', null), eventWithTime('b', 0)];
    const first = normalizeTranscriptEvents(events);
    const second = normalizeTranscriptEvents(events);
    expect(first).toEqual(second);
    expect(first.events.map((event) => event.timestampMs)).toEqual([1, 2]);
  });
});
