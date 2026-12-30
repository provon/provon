import { describe, expect, it } from 'vitest';
import type { AgentTaskComment } from '@provon/tasks/tasks';
import { inboxActivityExcerpt, inboxCommentRecipients } from './inbox-activities.js';

const members = [
  { userId: 'usr_owner', name: 'Olive Owner', email: 'olive@example.test' },
  { userId: 'usr_alex', name: 'Alex Morgan', email: 'alex@example.test' },
  { userId: 'usr_jane', name: null, email: 'jane@example.test' },
  { userId: 'usr_sam', name: 'Sam Lee', email: 'sam@example.test' },
];

const task = { created_by_type: 'user', created_by_id: 'usr_owner' };

function comment(overrides: Partial<AgentTaskComment> = {}): AgentTaskComment {
  return {
    id: 'atcm_1',
    task_id: 'attk_1',
    kind: 'comment',
    author_type: 'user',
    author_id: 'usr_alex',
    body: 'Looks good.',
    attachments: [],
    reply_to_comment_id: null,
    created_at: 1_000,
    ...overrides,
  };
}

describe('inbox comment recipients', () => {
  it('notifies mentions, the task creator and earlier commenters', () => {
    expect(
      inboxCommentRecipients({
        task,
        comments: [comment({ id: 'atcm_prev', author_id: 'usr_jane', body: 'Started this.' })],
        comment: comment({ body: 'Can you check @Sam Lee?' }),
        members,
      }),
    ).toEqual([
      { userId: 'usr_jane', kind: 'comment' },
      { userId: 'usr_owner', kind: 'comment' },
      { userId: 'usr_sam', kind: 'mention' },
    ]);
  });

  it('notifies the replied-to author and prefers mention over reply', () => {
    const parent = comment({ id: 'atcm_parent', author_id: 'usr_jane' });
    expect(
      inboxCommentRecipients({
        task,
        comments: [parent],
        comment: comment({ reply_to_comment_id: parent.id, body: 'Agreed.' }),
        members,
      }),
    ).toEqual([
      { userId: 'usr_jane', kind: 'reply' },
      { userId: 'usr_owner', kind: 'comment' },
    ]);
    expect(
      inboxCommentRecipients({
        task,
        comments: [parent],
        comment: comment({
          reply_to_comment_id: parent.id,
          body: '@jane@example.test Agreed.',
        }),
        members,
      }),
    ).toEqual([
      { userId: 'usr_jane', kind: 'mention' },
      { userId: 'usr_owner', kind: 'comment' },
    ]);
  });

  it('never notifies the author and treats mentioned members as followers', () => {
    expect(
      inboxCommentRecipients({
        task,
        comments: [
          comment({ id: 'atcm_old', author_id: 'usr_owner', body: 'Looping in @Sam Lee.' }),
        ],
        comment: comment({ author_id: 'usr_owner', body: 'Following up.' }),
        members,
      }),
    ).toEqual([{ userId: 'usr_sam', kind: 'comment' }]);
    expect(
      inboxCommentRecipients({
        task,
        comments: [],
        comment: comment({ author_id: 'usr_alex', body: 'Note to self @Alex Morgan' }),
        members,
      }),
    ).toEqual([{ userId: 'usr_owner', kind: 'comment' }]);
  });

  it('ignores recipients outside the project and extracts a short excerpt', () => {
    expect(
      inboxCommentRecipients({
        task,
        comments: [comment({ id: 'atcm_x', author_id: 'usr_removed' })],
        comment: comment({ body: '@usr_removed hello' }),
        members,
      }),
    ).toEqual([{ userId: 'usr_owner', kind: 'comment' }]);
    expect(inboxActivityExcerpt('  first line\n\nsecond   line  ')).toBe('first line second line');
    expect(inboxActivityExcerpt('x'.repeat(300))).toHaveLength(240);
  });
});
