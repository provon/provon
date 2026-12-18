import { describe, expect, it } from 'vitest';
import { parseClaudeCodeJsonlTranscript } from './claude-code.js';
import { parseCodexJsonlTranscript } from './codex.js';
import { parsePiTranscript } from './pi.js';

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
