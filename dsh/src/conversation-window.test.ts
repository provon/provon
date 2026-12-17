import { describe, expect, it } from 'vitest';
import type { Session, SessionEvent } from './dsh-types.js';
import { ConversationWindow, type ReviewTranscriptEntry } from './conversation-window.js';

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

function contentOf(entries: readonly ReviewTranscriptEntry[]) {
  return entries.map((entry) => {
    const { id: _id, ...content } = entry;
    return content;
  });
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

    expect(contentOf(window.deltaFor('session-1').entries)).toEqual([
      { kind: 'user', source: 'root_user', text: 'Clean build/' },
      { kind: 'user', source: 'unknown', text: 'AGENTS.md contents' },
      { kind: 'assistant', text: 'On it.' },
    ]);
  });

  it('assigns a stable id to every entry', () => {
    const window = new ConversationWindow();
    window.handle(session(), event('user/message', message('user', 'Hi', { kind: 'user' }), 1));
    const entries = window.deltaFor('session-1').entries;
    expect(entries).toHaveLength(1);
    expect(entries[0]?.id).toBeTruthy();
    expect(typeof entries[0]?.id).toBe('string');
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

    expect(contentOf(window.deltaFor('session-1').entries)).toEqual([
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

    const rootEntry = window.deltaFor('root').entries[0];
    const childEntries = window.deltaFor('child').entries;
    expect(contentOf(childEntries)).toEqual([
      { kind: 'user', source: 'root_user', text: 'Audit the repo.' },
      { kind: 'user', source: 'parent_agent', text: 'Check deps.' },
    ]);
    // The inherited parent entry keeps its identity so the shared conversation
    // de-duplicates it when both sessions report it.
    expect(childEntries[0]?.id).toBe(rootEntry?.id);
  });

  it('returns an empty delta before anything is observed and after a clear', () => {
    const window = new ConversationWindow();
    expect(window.deltaFor('session-1').entries).toEqual([]);
    const active = session();
    window.handle(active, event('user/message', message('user', 'Hi', { kind: 'user' })));
    window.clear('session-1');
    expect(window.deltaFor('session-1').entries).toEqual([]);
    expect(window.deltaFor('session-1').cursor).toBeNull();
  });

  it('bounds the window and drops the oldest entries', () => {
    const window = new ConversationWindow();
    const active = session();
    for (let index = 0; index < 40; index += 1) {
      window.handle(
        active,
        event('assistant/message', message('assistant', `step ${index}`), index),
      );
    }
    const delta = window.deltaFor('session-1');
    expect(delta.entries).toHaveLength(32);
    expect(delta.entries[0]).toMatchObject({ kind: 'assistant', text: 'step 8' });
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

    expect(window.deltaFor('session-1').entries[0]).toMatchObject({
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

    expect(window.deltaFor('session-1').entries[0]).toMatchObject({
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

    const entries = window.deltaFor('session-1').entries;
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ kind: 'user', text: 'Real ask.' });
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
      .deltaFor('session-1')
      .entries.filter((entry) => entry.kind === 'tool_output');
    expect(toolOutputs.map((entry) => ('isError' in entry ? entry.isError : false))).toEqual([
      true,
      true,
      false,
    ]);
  });

  describe('incremental send position', () => {
    it('sends only entries appended after acknowledgement on the next delta', () => {
      const window = new ConversationWindow();
      const active = session();
      window.handle(
        active,
        event('user/message', message('user', 'First ask.', { kind: 'user' }), 1),
      );
      const first = window.deltaFor('session-1');
      expect(first.entries).toHaveLength(1);
      window.acknowledge('session-1', first, 'cursor-1');

      window.handle(active, event('assistant/message', message('assistant', 'On it.'), 2));
      const second = window.deltaFor('session-1');
      expect(second.entries).toHaveLength(1);
      expect(second.entries[0]).toMatchObject({ kind: 'assistant', text: 'On it.' });
      expect(second.cursor).toBe('cursor-1');

      window.acknowledge('session-1', second, 'cursor-2');
      expect(window.deltaFor('session-1').entries).toEqual([]);
      expect(window.deltaFor('session-1').cursor).toBe('cursor-2');
    });

    it('re-attests acknowledged root instructions via retained on later deltas', () => {
      const window = new ConversationWindow();
      const active = session();
      window.handle(
        active,
        event('user/message', message('user', 'First ask.', { kind: 'user' }), 1),
      );
      const first = window.deltaFor('session-1');
      // The root is carried in the first delta, so it is not duplicated.
      expect(first.retainedUserInstructions).toEqual([]);
      window.acknowledge('session-1', first, 'cursor-1');

      window.handle(active, event('assistant/message', message('assistant', 'On it.'), 2));
      const second = window.deltaFor('session-1');
      expect(second.entries).toHaveLength(1);
      expect(second.retainedUserInstructions).toEqual(['First ask.']);

      // Once the assistant batch is acknowledged and nothing new arrived, the
      // empty delta still re-attests the root so authority survives.
      window.acknowledge('session-1', second, 'cursor-2');
      expect(window.deltaFor('session-1').retainedUserInstructions).toEqual(['First ask.']);
    });

    it('replays the same batch with identical ids while unacknowledged (retry safe)', () => {
      const window = new ConversationWindow();
      const active = session();
      window.handle(active, event('user/message', message('user', 'Do it.', { kind: 'user' }), 1));
      window.handle(active, event('assistant/message', message('assistant', 'Working.'), 2));

      const attempt = window.deltaFor('session-1');
      // The HTTP attempt failed before acknowledgement: the next attempt must
      // carry the exact same stable ids so the server de-duplicates.
      const retry = window.deltaFor('session-1');
      expect(retry.entries.map((entry) => entry.id)).toEqual(attempt.entries.map((e) => e.id));
      expect(retry.entries).toEqual(attempt.entries);

      window.acknowledge('session-1', attempt, 'cursor-1');
      expect(window.deltaFor('session-1').entries).toEqual([]);
    });

    it('keeps the watermark per session', () => {
      const window = new ConversationWindow();
      window.handle(session('a'), event('user/message', message('user', 'A', { kind: 'user' }), 1));
      window.handle(session('b'), event('user/message', message('user', 'B', { kind: 'user' }), 1));
      const deltaA = window.deltaFor('a');
      window.acknowledge('a', deltaA, 'cursor-a');

      expect(window.deltaFor('a').entries).toEqual([]);
      expect(window.deltaFor('b').entries).toHaveLength(1);
      expect(window.deltaFor('b').cursor).toBeNull();
    });
  });
});
