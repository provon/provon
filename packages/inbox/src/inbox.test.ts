import { describe, expect, it } from 'vitest';
import {
  inboxActivityItem,
  inboxItemForTask,
  inboxItemSnoozedUntil,
  inboxViewForItem,
  isInboxItemArchived,
  isInboxItemRead,
  type InboxItem,
  type InboxItemState,
} from './inbox.js';

const head = '4b7c1e2a9f3d8c6b5a4e3f2d1c0b9a8f7e6d5c4b';
const base = 'a'.repeat(40);

function task(overrides: Record<string, unknown> = {}) {
  return {
    stage: 'needs_input',
    updated_at: 5_000,
    open_question: null,
    latest_run: {
      id: 'atrn_1',
      completed_at: 4_000,
      failure_reason: 'git_push_authentication',
      result: { base_commit: base, head_commit: head, agent_session_id: 'sess-1' },
    },
    ...overrides,
  } as Parameters<typeof inboxItemForTask>[0];
}

function item(overrides: Partial<InboxItem> = {}): InboxItem {
  return {
    id: 'atrn_1',
    kind: 'unblock',
    since: 4_000,
    headline: 'Restore Git push access to continue',
    guidance: null,
    progress: [],
    continuesContext: null,
    ...overrides,
  };
}

function state(overrides: Partial<InboxItemState> = {}): InboxItemState {
  return {
    taskId: 'atask_1',
    readItemId: null,
    archivedItemId: null,
    snoozedItemId: null,
    snoozedUntil: null,
    ...overrides,
  };
}

describe('inboxItemForTask', () => {
  it('describes a rejected push as an unblock handoff with confirmed progress', () => {
    const entry = inboxItemForTask(task(), {
      online: false,
      last_seen_at: 1,
      device_name: 'Alex’s MacBook Pro',
      session_resume: true,
    });
    expect(entry).toMatchObject({
      kind: 'unblock',
      headline: 'Restore Git push access to continue',
      guidance:
        'Git push was rejected on Alex’s MacBook Pro. Restore access there, then continue the task.',
      progress: [{ label: 'commit', value: '4b7c1e2a9f3d' }],
      continuesContext: true,
    });
  });

  it('keeps an open question as an answer handoff', () => {
    const entry = inboxItemForTask(
      task({ open_question: { id: 'atqu_1', asked_at: 3_000 } }),
      null,
    );
    expect(entry).toMatchObject({
      id: 'atqu_1',
      kind: 'answer',
      since: 3_000,
      headline: 'The agent needs your answer',
    });
  });

  it('reports a disconnect while a task is working on an offline runner', () => {
    const entry = inboxItemForTask(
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
    expect(entry).toMatchObject({
      id: 'atrn_2:offline:2000',
      kind: 'reconnect',
      since: 2_000,
      progress: [],
      continuesContext: null,
    });
  });

  it('falls back to a decide handoff for an unexplained failed run', () => {
    const entry = inboxItemForTask(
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
    expect(entry).toMatchObject({ kind: 'decide', progress: [], continuesContext: null });
  });

  it('represents a finished run as a review handoff', () => {
    const entry = inboxItemForTask(
      task({
        stage: 'review',
        latest_run: {
          id: 'atrn_4',
          completed_at: 4_000,
          failure_reason: null,
          result: { agent_session_id: 'sess-2' },
        },
      }),
      null,
    );
    expect(entry).toMatchObject({ kind: 'review', since: 4_000, progress: [] });

    const resumed = inboxItemForTask(
      task({
        stage: 'review',
        latest_run: {
          id: 'atrn_5',
          completed_at: 4_000,
          failure_reason: null,
          result: { agent_session_id: 'sess-2' },
        },
      }),
      { online: true, last_seen_at: 1, device_name: 'macbook', session_resume: false },
    );
    expect(resumed?.continuesContext).toBeNull();
  });

  it('produces nothing once the task moved on', () => {
    expect(inboxItemForTask(task({ stage: 'queued' }), null)).toBeNull();
    expect(inboxItemForTask(task({ stage: 'accepted' }), null)).toBeNull();
    expect(
      inboxItemForTask(task({ stage: 'queued' }), {
        online: true,
        last_seen_at: 1,
        device_name: 'macbook',
      }),
    ).toBeNull();
    expect(
      inboxItemForTask(task({ stage: 'working' }), {
        online: true,
        last_seen_at: 1,
        device_name: 'macbook',
      }),
    ).toBeNull();
  });

  it('surfaces a queued task whose bound runner is offline', () => {
    const entry = inboxItemForTask(
      task({
        stage: 'queued',
        latest_run: {
          id: 'atrn_queued',
          completed_at: null,
          failure_reason: null,
          result: null,
        },
      }),
      { online: false, last_seen_at: 2_000, device_name: 'Studio Mac' },
    );
    expect(entry).toMatchObject({
      id: 'atrn_queued:runner-offline:2000',
      kind: 'reconnect',
      headline: 'Waiting for Studio Mac to come online',
    });
  });

  it('represents the latest comment activity when it is newer than the handoff', () => {
    const activity = {
      taskId: 'atask_1',
      commentId: 'atcm_1',
      kind: 'mention' as const,
      actorType: 'user',
      actorId: 'user-2',
      excerpt: 'Can you check the migration?',
      createdAt: 6_000,
    };
    const withActivity = inboxItemForTask(
      task({
        stage: 'working',
        latest_run: { id: 'atrn_1', completed_at: null, failure_reason: null, result: null },
      }),
      null,
      { activity, actorLabel: 'Alex Morgan' },
    );
    expect(withActivity).toEqual({
      id: 'atcm_1',
      kind: 'mention',
      since: 6_000,
      headline: 'Alex Morgan mentioned you',
      guidance: 'Can you check the migration?',
      progress: [],
      continuesContext: null,
    });

    // An older comment does not displace the actionable handoff.
    const review = inboxItemForTask(
      task({
        stage: 'review',
        latest_run: {
          id: 'atrn_2',
          completed_at: 7_000,
          failure_reason: null,
          result: { agent_session_id: 'sess-2' },
        },
      }),
      null,
      { activity: { ...activity, kind: 'reply', createdAt: 6_000 }, actorLabel: 'Alex Morgan' },
    );
    expect(review).toMatchObject({ id: 'atrn_2:review', kind: 'review' });
  });

  it('drops empty activity excerpts and falls back to a neutral actor label', () => {
    const item = inboxActivityItem(
      {
        taskId: 'atask_1',
        commentId: 'atcm_2',
        kind: 'comment',
        actorType: 'user',
        actorId: 'user-missing',
        excerpt: '   ',
        createdAt: 2_000,
      },
      '',
    );
    expect(item).toMatchObject({
      id: 'atcm_2',
      kind: 'comment',
      headline: 'A teammate commented on this task',
      guidance: null,
    });
  });
});

describe('inbox item state', () => {
  it('tracks read and archived state per handoff id', () => {
    const current = item({ id: 'atrn_1' });
    const next = item({ id: 'atrn_2' });
    const handled = state({ readItemId: 'atrn_1', archivedItemId: 'atrn_1' });
    expect(isInboxItemRead(current, handled)).toBe(true);
    expect(isInboxItemArchived(current, handled)).toBe(true);
    expect(isInboxItemRead(next, handled)).toBe(false);
    expect(isInboxItemArchived(next, handled)).toBe(false);
  });

  it('snoozes only the handoff that was snoozed, until its return time', () => {
    const current = item({ id: 'atrn_1' });
    const next = item({ id: 'atrn_2' });
    const snoozed = state({ snoozedItemId: 'atrn_1', snoozedUntil: 10_000 });
    expect(inboxItemSnoozedUntil(current, snoozed, 5_000)).toBe(10_000);
    expect(inboxViewForItem(current, snoozed, 5_000)).toBe('snoozed');
    expect(inboxItemSnoozedUntil(current, snoozed, 10_000)).toBeNull();
    expect(inboxViewForItem(current, snoozed, 10_000)).toBe('inbox');
    expect(inboxViewForItem(next, snoozed, 5_000)).toBe('inbox');
  });

  it('keeps a snooze through routine comment activity but wakes for a mention', () => {
    const snoozed = state({ snoozedItemId: 'atrn_1', snoozedUntil: 10_000 });
    const comment = item({ id: 'atcm_1', kind: 'comment' });
    const reply = item({ id: 'atcm_2', kind: 'reply' });
    const mention = item({ id: 'atcm_3', kind: 'mention' });
    expect(inboxItemSnoozedUntil(comment, snoozed, 5_000)).toBe(10_000);
    expect(inboxViewForItem(comment, snoozed, 5_000)).toBe('snoozed');
    expect(inboxItemSnoozedUntil(reply, snoozed, 5_000)).toBe(10_000);
    expect(inboxViewForItem(reply, snoozed, 5_000)).toBe('snoozed');
    expect(inboxItemSnoozedUntil(mention, snoozed, 5_000)).toBeNull();
    expect(inboxViewForItem(mention, snoozed, 5_000)).toBe('inbox');
  });

  it('shows archived items in the archive even while snoozed', () => {
    const current = item({ id: 'atrn_1' });
    const handled = state({
      archivedItemId: 'atrn_1',
      snoozedItemId: 'atrn_1',
      snoozedUntil: 10_000,
    });
    expect(inboxViewForItem(current, handled, 5_000)).toBe('archived');
  });

  it('treats a task without handling state as an unread inbox item', () => {
    const current = item();
    expect(inboxViewForItem(current, null, 5_000)).toBe('inbox');
    expect(isInboxItemRead(current, null)).toBe(false);
  });
});
