import { describe, expect, it } from 'vitest';
import type { Session, SessionEvent } from './dsh-types.js';
import { ConversationWindow } from './conversation-window.js';

function session(id = 'session-1', header?: Session['header']): Session {
  return { id, ...(header ? { header } : {}) };
}

function event(type: string, data: unknown, seq = 1): SessionEvent {
  return { type, seq, time: 1_000 + seq, data };
}

function contentBlocks(text: string) {
  return [{ type: 'text', text }];
}

// Real dsh `user/message` events are the message itself: `role`/`content`
// live on `data` alongside `source`. Assistant events wrap the message in
// `data.message`.
function message(role: 'user' | 'assistant', text: string, source?: { kind: string }) {
  if (role === 'user') {
    return {
      role: 'user',
      content: contentBlocks(text),
      ...(source ? { source } : {}),
    };
  }
  return { message: { role, content: contentBlocks(text) } };
}

describe('ConversationWindow', () => {
  it('records only direct human prompts as root authority', () => {
    const window = new ConversationWindow();
    const active = session();
    window.handle(
      active,
      event('user/message', message('user', 'Clean build/', { kind: 'user' }), 1),
    );
    window.handle(
      active,
      event('user/message', message('user', 'AGENTS.md contents', { kind: 'context' }), 2),
    );
    window.handle(active, event('assistant/message', message('assistant', 'On it.'), 3));

    expect(window.reviewFor('session-1')?.transcript).toEqual([
      { kind: 'user', source: 'root_user', text: 'Clean build/' },
      { kind: 'user', source: 'unknown', text: 'AGENTS.md contents' },
      { kind: 'assistant', text: 'On it.' },
    ]);
  });

  it('records tool calls and results as their own entries', () => {
    const window = new ConversationWindow();
    const active = session();
    window.handle(
      active,
      event('tool/call', { callId: 'call_1', name: 'Bash', arguments: { command: 'ls' } }, 1),
    );
    window.handle(
      active,
      event(
        'tool/result',
        { message: { toolCallId: 'call_1', content: [{ type: 'text', text: 'dist' }] } },
        2,
      ),
    );

    expect(window.reviewFor('session-1')?.transcript).toEqual([
      { kind: 'tool_call', callId: 'call_1', name: 'Bash', arguments: { command: 'ls' } },
      { kind: 'tool_output', callId: 'call_1', text: 'dist' },
    ]);
  });

  it('marks a subagent prompt as a parent-agent task and inherits the root window', () => {
    const window = new ConversationWindow();
    window.handle(
      session('root'),
      event('user/message', message('user', 'Audit the repo.', { kind: 'user' })),
    );
    const child = session('child', { origin: 'subagent', parentSession: 'root' });
    window.handle(child, event('user/message', message('user', 'Check deps.', { kind: 'user' })));

    expect(window.reviewFor('child')?.transcript).toEqual([
      { kind: 'user', source: 'root_user', text: 'Audit the repo.' },
      { kind: 'user', source: 'parent_agent', text: 'Check deps.' },
    ]);
  });

  it('returns null before anything is observed and after a clear', () => {
    const window = new ConversationWindow();
    expect(window.reviewFor('session-1')).toBeNull();
    const active = session();
    window.handle(active, event('user/message', message('user', 'Hi', { kind: 'user' })));
    window.clear('session-1');
    expect(window.reviewFor('session-1')).toBeNull();
  });

  it('bounds the window and reports truncation', () => {
    const window = new ConversationWindow();
    const active = session();
    for (let index = 0; index < 40; index += 1) {
      window.handle(
        active,
        event('assistant/message', message('assistant', `step ${index}`), index),
      );
    }
    const review = window.reviewFor('session-1');
    expect(review?.transcript).toHaveLength(32);
    expect(review?.transcript[0]).toEqual({ kind: 'assistant', text: 'step 8' });
    expect(review?.transcript_truncated).toBe(true);
  });

  it('reads root text from the real top-level user payload', () => {
    const window = new ConversationWindow();
    const active = session();
    // Captured shape of a dsh `user/message` event (SessionEventMap UserMessage).
    window.handle(
      active,
      event(
        'user/message',
        {
          role: 'user',
          source: { kind: 'user' },
          content: [{ type: 'text', text: 'Delete the staging directory.' }],
        },
        1,
      ),
    );

    const entry = window.reviewFor('session-1')?.transcript[0];
    expect(entry).toEqual({
      kind: 'user',
      source: 'root_user',
      text: 'Delete the staging directory.',
    });
  });

  it('falls back to a nested message.content user payload', () => {
    const window = new ConversationWindow();
    const active = session();
    window.handle(
      active,
      event(
        'user/message',
        {
          source: { kind: 'user' },
          message: { role: 'user', content: [{ type: 'text', text: 'Nested prompt.' }] },
        },
        1,
      ),
    );

    expect(window.reviewFor('session-1')?.transcript[0]).toMatchObject({
      kind: 'user',
      text: 'Nested prompt.',
    });
  });

  it('drops empty user messages instead of keeping an empty root instruction', () => {
    const window = new ConversationWindow();
    const active = session();
    window.handle(
      active,
      event('user/message', { role: 'user', source: { kind: 'user' }, content: [] }, 1),
    );
    window.handle(
      active,
      event(
        'user/message',
        { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'Real ask.' }] },
        2,
      ),
    );

    const transcript = window.reviewFor('session-1')?.transcript ?? [];
    expect(transcript).toHaveLength(1);
    expect(transcript[0]).toMatchObject({ kind: 'user', text: 'Real ask.' });
  });

  it('marks tool results failed from data.error and bash exit markers', () => {
    const window = new ConversationWindow();
    const active = session();
    window.handle(
      active,
      event('tool/call', { callId: 'err_1', name: 'Bash', arguments: { command: 'boom' } }, 1),
    );
    window.handle(
      active,
      event(
        'tool/result',
        {
          message: { toolCallId: 'err_1', content: [{ type: 'text', text: 'stack trace' }] },
          error: { name: 'Error', code: 'ENOENT', reason: 'missing' },
        },
        2,
      ),
    );
    window.handle(
      active,
      event('tool/call', { callId: 'exit_1', name: 'Bash', arguments: { command: 'false' } }, 3),
    );
    window.handle(
      active,
      event(
        'tool/result',
        {
          message: {
            toolCallId: 'exit_1',
            content: [{ type: 'text', text: 'command failed\n[exit code: 1]' }],
          },
        },
        4,
      ),
    );
    window.handle(
      active,
      event('tool/call', { callId: 'ok_1', name: 'Bash', arguments: { command: 'true' } }, 5),
    );
    window.handle(
      active,
      event(
        'tool/result',
        {
          message: { toolCallId: 'ok_1', content: [{ type: 'text', text: 'done [exit code: 0]' }] },
        },
        6,
      ),
    );

    const toolOutputs = window
      .reviewFor('session-1')!
      .transcript.filter((entry) => entry.kind === 'tool_output');
    expect(toolOutputs.map((entry) => ('isError' in entry ? entry.isError : false))).toEqual([
      true,
      true,
      false,
    ]);
  });
});
