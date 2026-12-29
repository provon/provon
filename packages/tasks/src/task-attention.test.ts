import { describe, expect, it } from 'vitest';
import { taskAttentionFor } from './task-attention.js';

const head = '4b7c1e2a9f3d8c6b5a4e3f2d1c0b9a8f7e6d5c4b';
const base = 'a'.repeat(40);

function task(overrides: Record<string, unknown> = {}) {
  return {
    stage: 'needs_you',
    updated_at: 5_000,
    open_question: null,
    latest_run: {
      id: 'atrn_1',
      completed_at: 4_000,
      failure_reason: 'git_push_authentication',
      result: { base_commit: base, head_commit: head, session_id: 'sess-1' },
    },
    ...overrides,
  } as Parameters<typeof taskAttentionFor>[0];
}

describe('taskAttentionFor', () => {
  it('describes a rejected push as a generic unblock handoff with progress', () => {
    const attention = taskAttentionFor(task(), {
      online: false,
      last_seen_at: 1,
      device_name: 'Alex’s MacBook Pro',
    });
    expect(attention).toMatchObject({
      kind: 'unblock',
      headline: 'Restore Git push access to continue',
      guidance:
        'Git push was rejected on Alex’s MacBook Pro. Restore access there, then continue the task.',
      progress: [{ label: 'commit', value: '4b7c1e2a9f3d' }],
      continuesContext: true,
    });
  });

  it('keeps an open question as an answer handoff', () => {
    const attention = taskAttentionFor(
      task({ open_question: { id: 'atqu_1', asked_at: 3_000 } }),
      null,
    );
    expect(attention).toMatchObject({
      id: 'atqu_1',
      kind: 'answer',
      since: 3_000,
      headline: 'The agent needs your answer',
    });
  });

  it('reports a disconnect while a task is working on an offline runner', () => {
    const attention = taskAttentionFor(
      task({
        stage: 'working',
        latest_run: {
          id: 'atrn_2',
          completed_at: null,
          failure_reason: null,
          result: null,
        },
      }),
      { online: false, last_seen_at: 2_000, device_name: 'Studio Mac' },
    );
    expect(attention).toMatchObject({
      id: 'atrn_2:offline:2000',
      kind: 'reconnect',
      since: 2_000,
      progress: [],
      continuesContext: null,
    });
  });

  it('falls back to a decide handoff for an unexplained failed run', () => {
    const attention = taskAttentionFor(
      task({
        latest_run: {
          id: 'atrn_3',
          completed_at: 4_000,
          failure_reason: 'agent_exit_nonzero',
          result: null,
        },
      }),
      null,
    );
    expect(attention).toMatchObject({ kind: 'decide', progress: [], continuesContext: null });
  });

  it('represents a finished run as a review handoff', () => {
    const attention = taskAttentionFor(
      task({
        stage: 'review',
        latest_run: {
          id: 'atrn_4',
          completed_at: 4_000,
          failure_reason: null,
          result: { session_id: 'sess-2' },
        },
      }),
      null,
    );
    expect(attention).toMatchObject({ kind: 'review', since: 4_000, progress: [] });
  });
});
