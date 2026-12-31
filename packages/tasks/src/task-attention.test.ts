import { describe, expect, it } from 'vitest';
import { deriveTaskAttention, taskRunProgress } from './task-attention.js';
import { buildAgentTaskRunPrompt } from './tasks.js';

const base = 'a'.repeat(40);
const head = '4b7c1e2a9f3d8c6b5a4e3f2d1c0b9a8f7e6d5c4b';

function subject(overrides: Record<string, unknown> = {}) {
  return {
    stage: 'needs_input' as const,
    updated_at: 5_000,
    open_question: null,
    latest_run: {
      id: 'atrn_1',
      completed_at: 4_000,
      failure_reason: 'agent_exit_nonzero',
      result: { base_commit: base, head_commit: head },
    },
    ...overrides,
  };
}

describe('taskRunProgress', () => {
  it('reports a new commit and uncommitted working-tree changes', () => {
    expect(
      taskRunProgress({
        base_commit: base,
        head_commit: head,
        changes: {
          cwd: '/workspace/project',
          total: 3,
          added: 12,
          deleted: 4,
          files: [{ path: 'src/a.ts', added: 12, deleted: 4 }],
        },
      }),
    ).toEqual([
      { label: 'commit', value: '4b7c1e2a9f3d' },
      { label: 'changes', value: '3 files (+12 -4)' },
    ]);
    expect(taskRunProgress({ base_commit: base, head_commit: base })).toEqual([]);
  });

  it('reports files produced without git or line counts', () => {
    expect(
      taskRunProgress({
        changes: {
          cwd: '/workspace/output',
          total: 2,
          added: 0,
          deleted: 0,
          files: [
            { path: 'brief.md', added: 0, deleted: 0, status: 'added', size: 2048 },
            { path: 'cover.png', added: 0, deleted: 0, status: 'added', size: 4096 },
          ],
        },
      }),
    ).toEqual([{ label: 'changes', value: '2 files' }]);
  });
});

describe('deriveTaskAttention', () => {
  it('derives the same handoff from the given runner presence without storing it', () => {
    expect(
      deriveTaskAttention({
        task: subject(),
        runner: { online: true, last_seen_at: 9_000, device_name: 'Studio Mac' },
      }),
    ).toMatchObject({
      id: 'atrn_1',
      kind: 'decide',
      progress: [{ label: 'commit', value: '4b7c1e2a9f3d' }],
      continuesContext: null,
    });
  });

  it('surfaces queued work whose runner is offline and hides it while online', () => {
    const queued = subject({
      stage: 'queued',
      latest_run: {
        id: 'atrn_q',
        completed_at: null,
        failure_reason: null,
        result: null,
      },
    });
    expect(
      deriveTaskAttention({
        task: queued,
        runner: { online: false, last_seen_at: 8_000, device_name: 'Build Studio' },
      }),
    ).toMatchObject({
      id: 'atrn_q:runner-offline:8000',
      kind: 'reconnect',
      headline: 'Waiting for Build Studio to come online',
    });
    expect(
      deriveTaskAttention({
        task: queued,
        runner: { online: true, last_seen_at: 9_000, device_name: 'Build Studio' },
      }),
    ).toBeNull();
  });

  it('withholds the continue-context claim when the runner cannot resume sessions', () => {
    const task = subject({
      latest_run: {
        id: 'atrn_2',
        completed_at: 4_000,
        failure_reason: 'runner_lost',
        result: { agent_session_id: 'sess-1' },
      },
    });
    expect(
      deriveTaskAttention({
        task,
        runner: { online: true, last_seen_at: 9_000, device_name: 'mac', session_resume: false },
      }),
    ).toMatchObject({ kind: 'reconnect', continuesContext: null });
    expect(
      deriveTaskAttention({
        task,
        runner: { online: true, last_seen_at: 9_000, device_name: 'mac', session_resume: true },
      }),
    ).toMatchObject({ continuesContext: true });
  });
});

describe('incremental run prompt', () => {
  it('delivers only new team input and states how the run continues', () => {
    const comments = [
      {
        id: 'atcm_old',
        task_id: 'attk_1',
        kind: 'comment' as const,
        author_type: 'user',
        author_id: 'user-1',
        body: 'Old feedback',
        attachments: [],
        reply_to_comment_id: null,
        created_at: 2_000,
      },
    ];
    const prompt = buildAgentTaskRunPrompt({
      prompt: 'Fix it',
      comments,
      questions: [],
      deliveredBefore: 3_000,
      pendingComment: {
        id: 'pending',
        task_id: 'attk_1',
        kind: 'rejection',
        author_type: 'user',
        author_id: 'user-1',
        body: 'Add a test',
        attachments: [],
        reply_to_comment_id: null,
        created_at: 4_000,
      },
      continuation: {
        kind: 'follow_up',
        progress: [{ label: 'commit', value: '4b7c1e2a9f3d' }],
      },
    });
    expect(prompt).not.toContain('Old feedback');
    expect(prompt).toContain('Requested changes: Add a test');
    expect(prompt).toContain('Last confirmed progress: commit 4b7c1e2a9f3d.');
    expect(prompt).toContain('This continues the same task in the existing workspace.');
  });
});
