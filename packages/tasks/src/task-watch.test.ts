import { describe, expect, it } from 'vitest';
import {
  TASK_WATCH_MAX_COMMENT_WAKES,
  TASK_WATCH_MAX_FIX_CYCLES,
  buildTaskWatchEventPrompt,
  decideTaskWatchEvent,
  normalizeGitHubRepository,
  type TaskWatch,
  type TaskWatchEventInput,
} from './task-watch.js';

function watch(overrides: Partial<TaskWatch> = {}): TaskWatch {
  return {
    id: 'atwt_1',
    project_id: 'project-1',
    task_id: 'attk_1',
    provider: 'github',
    kind: 'pull_request',
    repo: 'acme/docs',
    number: 12,
    status: 'watching',
    draft: false,
    head_sha: 'aaaa1111',
    last_event_at: 1_000,
    fix_cycles: 0,
    comment_wakes: 0,
    paused_reason: null,
    created_at: 1_000,
    updated_at: 1_000,
    ...overrides,
  };
}

function event(overrides: Partial<TaskWatchEventInput> = {}): TaskWatchEventInput {
  return {
    provider: 'github',
    kind: 'pull_request',
    repo: 'acme/docs',
    number: 12,
    action: 'synchronize',
    head_sha: 'bbbb2222',
    draft: false,
    actor: 'octocat',
    actor_kind: 'agent',
    review_bot: false,
    detail: null,
    occurred_at: 2_000,
    ...overrides,
  };
}

const reviewStage = 'review' as const;

describe('task watch event decisions', () => {
  it('wakes on a new commit, updates the head, and counts the fix cycle', () => {
    const decision = decideTaskWatchEvent({
      watch: watch(),
      event: event(),
      taskStage: reviewStage,
      now: 3_000,
    });
    expect(decision).toMatchObject({
      decision: 'wake',
      reason: 'woke',
      handoff_note: null,
      watch: { head_sha: 'bbbb2222', fix_cycles: 1, last_event_at: 2_000, updated_at: 3_000 },
    });
  });

  it('drops duplicate heads, stale events, review bots, and unknown draft state', () => {
    const duplicate = decideTaskWatchEvent({
      watch: watch({ head_sha: 'BBBB2222' }),
      event: event(),
      taskStage: reviewStage,
      now: 3_000,
    });
    expect(duplicate).toMatchObject({ decision: 'drop', reason: 'duplicate_head' });

    const stale = decideTaskWatchEvent({
      watch: watch({ last_event_at: 2_500 }),
      event: event({ occurred_at: 2_000 }),
      taskStage: reviewStage,
      now: 3_000,
    });
    expect(stale).toMatchObject({ decision: 'drop', reason: 'stale_event' });
    expect(stale.watch.last_event_at).toBe(2_500);

    const bot = decideTaskWatchEvent({
      watch: watch(),
      event: event({ action: 'review_comment', review_bot: true }),
      taskStage: reviewStage,
      now: 3_000,
    });
    expect(bot).toMatchObject({ decision: 'drop', reason: 'review_bot' });

    const draft = decideTaskWatchEvent({
      watch: watch(),
      event: event({ draft: true }),
      taskStage: reviewStage,
      now: 3_000,
    });
    expect(draft).toMatchObject({ decision: 'drop', reason: 'draft_pr' });

    const unknownDraft = decideTaskWatchEvent({
      watch: watch(),
      event: event({ draft: null }),
      taskStage: reviewStage,
      now: 3_000,
    });
    expect(unknownDraft).toMatchObject({ decision: 'drop', reason: 'draft_unknown' });
  });

  it('stays silent for informational actions', () => {
    for (const action of ['opened', 'checks_passed'] as const) {
      const decision = decideTaskWatchEvent({
        watch: watch(),
        event: event({ action }),
        taskStage: reviewStage,
        now: 3_000,
      });
      expect(decision).toMatchObject({ decision: 'drop', reason: 'no_action_needed' });
    }
  });

  it('pauses when the team pushes commits outside the task', () => {
    const decision = decideTaskWatchEvent({
      watch: watch(),
      event: event({ actor_kind: 'team' }),
      taskStage: reviewStage,
      now: 3_000,
    });
    expect(decision).toMatchObject({
      decision: 'pause',
      reason: 'human_takeover',
      watch: { status: 'paused', paused_reason: 'human_takeover' },
    });
    expect(decision.handoff_note).toContain('acme/docs#12');
    expect(decision.handoff_note).toContain('Resume');
  });

  it('pauses after repeated fix cycles or comment-only wakes', () => {
    const cappedFix = decideTaskWatchEvent({
      watch: watch({ fix_cycles: TASK_WATCH_MAX_FIX_CYCLES }),
      event: event({ action: 'checks_failed' }),
      taskStage: reviewStage,
      now: 3_000,
    });
    expect(cappedFix).toMatchObject({
      decision: 'pause',
      reason: 'fix_cycle_cap',
      watch: { status: 'paused', paused_reason: 'fix_cycle_cap' },
    });

    const cappedComments = decideTaskWatchEvent({
      watch: watch({ comment_wakes: TASK_WATCH_MAX_COMMENT_WAKES }),
      event: event({ action: 'review_comment', head_sha: 'aaaa1111' }),
      taskStage: reviewStage,
      now: 3_000,
    });
    expect(cappedComments).toMatchObject({
      decision: 'pause',
      reason: 'comment_cap',
      watch: { status: 'paused', paused_reason: 'comment_cap' },
    });

    const firstComment = decideTaskWatchEvent({
      watch: watch({ comment_wakes: 2, head_sha: 'aaaa1111' }),
      event: event({ action: 'review_comment', head_sha: 'aaaa1111' }),
      taskStage: reviewStage,
      now: 3_000,
    });
    expect(firstComment).toMatchObject({
      decision: 'wake',
      watch: { comment_wakes: 3, fix_cycles: 0 },
    });

    const newHeadResetsComments = decideTaskWatchEvent({
      watch: watch({ comment_wakes: 2, head_sha: 'aaaa1111' }),
      event: event({ action: 'review_comment', head_sha: 'cccc3333' }),
      taskStage: reviewStage,
      now: 3_000,
    });
    expect(newHeadResetsComments).toMatchObject({
      decision: 'wake',
      watch: { comment_wakes: 1, head_sha: 'cccc3333' },
    });
  });

  it('drops events while the task is busy or closed, and records paused watches', () => {
    expect(
      decideTaskWatchEvent({
        watch: watch(),
        event: event(),
        taskStage: 'working',
        now: 3_000,
      }),
    ).toMatchObject({ decision: 'drop', reason: 'task_busy' });
    expect(
      decideTaskWatchEvent({
        watch: watch(),
        event: event(),
        taskStage: 'accepted',
        now: 3_000,
      }),
    ).toMatchObject({ decision: 'drop', reason: 'task_closed' });

    const paused = decideTaskWatchEvent({
      watch: watch({ status: 'paused', paused_reason: 'human_takeover' }),
      event: event(),
      taskStage: reviewStage,
      now: 3_000,
    });
    expect(paused).toMatchObject({ decision: 'drop', reason: 'already_paused' });
  });

  it('wakes once for merged and closed pull requests and marks the watch terminal', () => {
    const merged = decideTaskWatchEvent({
      watch: watch(),
      event: event({ action: 'merged', draft: null }),
      taskStage: reviewStage,
      now: 3_000,
    });
    expect(merged).toMatchObject({
      decision: 'wake',
      watch: { status: 'merged' },
    });
    const closedWhilePaused = decideTaskWatchEvent({
      watch: watch({ status: 'paused', paused_reason: 'comment_cap' }),
      event: event({ action: 'closed', draft: null }),
      taskStage: reviewStage,
      now: 3_000,
    });
    expect(closedWhilePaused).toMatchObject({
      decision: 'drop',
      reason: 'already_paused',
      watch: { status: 'closed' },
    });
    const alreadyTerminal = decideTaskWatchEvent({
      watch: watch({ status: 'merged' }),
      event: event(),
      taskStage: reviewStage,
      now: 3_000,
    });
    expect(alreadyTerminal).toMatchObject({ decision: 'drop', reason: 'already_terminal' });
  });
});

describe('task watch helpers', () => {
  it('normalizes GitHub repository names', () => {
    expect(normalizeGitHubRepository(' acme/docs ')).toBe('acme/docs');
    expect(normalizeGitHubRepository('https://github.com/acme/docs')).toBeNull();
    expect(normalizeGitHubRepository('acme/..')).toBeNull();
    expect(normalizeGitHubRepository('acme')).toBeNull();
    expect(normalizeGitHubRepository(42)).toBeNull();
  });

  it('builds the follow-up prompt with the team thread and the event', () => {
    const prompt = buildTaskWatchEventPrompt({
      prompt: 'Fix the failing test',
      comments: [
        {
          id: 'atcm_1',
          task_id: 'attk_1',
          kind: 'comment',
          author_type: 'user',
          author_id: 'user-1',
          body: 'Check UTC+8 too.',
          created_at: 1_500,
        },
      ],
      questions: [],
      watch: { repo: 'acme/docs', number: 12 },
      event: {
        action: 'checks_failed',
        head_sha: 'bbbb2222',
        actor: 'ci',
        detail: 'pnpm test failed in test/date.test.ts',
      },
    });
    expect(prompt).toContain('Team comment: Check UTC+8 too.');
    expect(prompt).toContain('Watched pull request acme/docs#12 update:');
    expect(prompt).toContain('- Event: checks_failed by ci');
    expect(prompt).toContain('- Head commit: bbbb2222');
    expect(prompt).toContain('- Detail: pnpm test failed in test/date.test.ts');
  });
});
