import { describe, expect, it } from 'vitest';
import { projectTranscriptText } from '../../ingest/transcript-projection.js';
import { normalizeOpencodeMessages } from './opencode-payload.js';

describe('normalizeOpencodeMessages', () => {
  it('converts OpenCode info/parts pairs into projectable session records', () => {
    const messages = normalizeOpencodeMessages([
      {
        info: {
          id: 'msg-1',
          sessionID: 'sess-open-1',
          role: 'user',
          time: { created: 1_700_000_000_000 },
        },
        parts: [{ type: 'text', text: 'run tests' }],
      },
      {
        info: {
          id: 'msg-2',
          sessionID: 'sess-open-1',
          role: 'assistant',
          time: { created: 1_700_000_001_000 },
        },
        parts: [
          {
            type: 'tool',
            tool: 'bash',
            state: {
              status: 'completed',
              input: { command: 'npm test' },
              output: { exitCode: 0 },
            },
          },
          { type: 'text', text: 'all tests passed' },
        ],
      },
    ]);

    expect(messages).toHaveLength(2);
    expect(messages[0]).toMatchObject({
      sessionId: 'sess-open-1',
      role: 'user',
      content: 'run tests',
    });
    expect(String(messages[1]?.content)).toContain('[opencode:bash]');
    expect(String(messages[1]?.content)).toContain('all tests passed');

    const text = messages.map((message) => JSON.stringify(message)).join('\n');
    const projected = projectTranscriptText(text, {
      filePath: 'opencode-sess-open-1.jsonl',
      sourceOverride: 'generic',
    });
    expect(projected.eventCount).toBeGreaterThan(0);
    const root = projected.spans.find((span) => span.parent_span_id === null);
    expect(root?.conversation_id).toBe('generic:sess-open-1');
  });

  it('accepts plain role/content records', () => {
    const messages = normalizeOpencodeMessages([
      { role: 'assistant', content: 'hello', sessionId: 'sess-2' },
    ]);
    expect(messages[0]).toMatchObject({ role: 'assistant', content: 'hello' });
  });
});
