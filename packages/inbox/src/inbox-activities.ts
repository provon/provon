import type { AgentTaskComment } from '@provon/tasks/tasks';
import type { InboxActivityKind } from './inbox.js';
import type { InboxMember } from './inbox-members.js';
import { inboxMentionedMemberIds } from './inbox-mentions.js';

/**
 * Who a new task comment notifies. Mentions win over replies, which win over
 * following the task's thread. A task's creator, its commenters, and members
 * mentioned in its comments follow the thread; the author never notifies
 * themself.
 */

export interface InboxCommentRecipient {
  userId: string;
  kind: InboxActivityKind;
}

export interface InboxCommentNotificationInput {
  task: { created_by_type: string; created_by_id: string };
  /** Comments already on the task, before the new comment. */
  comments: readonly AgentTaskComment[];
  comment: Pick<AgentTaskComment, 'body' | 'author_type' | 'author_id' | 'reply_to_comment_id'>;
  members: readonly InboxMember[];
}

const EXCERPT_MAX_LENGTH = 240;

export function inboxActivityExcerpt(body: string): string {
  const collapsed = body.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= EXCERPT_MAX_LENGTH) return collapsed;
  return `${collapsed.slice(0, EXCERPT_MAX_LENGTH - 1)}…`;
}

export function inboxCommentRecipients(
  input: InboxCommentNotificationInput,
): InboxCommentRecipient[] {
  const { task, comments, comment, members } = input;
  const memberIds = new Set(members.map((member) => member.userId));
  if (memberIds.size === 0) return [];

  const actorId = comment.author_type === 'user' ? comment.author_id : null;
  const mentioned = new Set(inboxMentionedMemberIds(comment.body, members));
  const replyTarget = comment.reply_to_comment_id
    ? (comments.find((candidate) => candidate.id === comment.reply_to_comment_id) ?? null)
    : null;
  const replyAuthorId = replyTarget?.author_type === 'user' ? replyTarget.author_id : null;

  const subscribers = new Set<string>();
  if (task.created_by_type === 'user') subscribers.add(task.created_by_id);
  for (const existing of comments) {
    if (existing.author_type === 'user') subscribers.add(existing.author_id);
    for (const userId of inboxMentionedMemberIds(existing.body, members)) subscribers.add(userId);
  }

  const recipients = new Map<string, InboxActivityKind>();
  const assign = (userId: string | null, kind: InboxActivityKind): void => {
    if (!userId || userId === actorId || !memberIds.has(userId)) return;
    const current = recipients.get(userId);
    if (!current || activityPriority(kind) > activityPriority(current)) {
      recipients.set(userId, kind);
    }
  };
  for (const userId of mentioned) assign(userId, 'mention');
  assign(replyAuthorId, 'reply');
  for (const userId of subscribers) assign(userId, 'comment');

  return [...recipients.entries()]
    .map(([userId, kind]) => ({ userId, kind }))
    .sort((left, right) => left.userId.localeCompare(right.userId));
}

function activityPriority(kind: InboxActivityKind): number {
  switch (kind) {
    case 'mention':
      return 3;
    case 'reply':
      return 2;
    case 'comment':
      return 1;
  }
}
