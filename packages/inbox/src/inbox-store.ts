import type { InboxActivity, InboxActivityKind, InboxItemState } from './inbox.js';
import type { InboxNotificationPreferences } from './inbox-notifications.js';

/**
 * Persistence port for a project member's inbox: notification preferences, how
 * they handled each task's current inbox item, and the latest comment activity
 * addressed to them per task. Handoff items are derived from task state and
 * never stored; comment activity is recorded when the comment is written.
 */

export interface RecordInboxActivityInput {
  projectId: string;
  taskId: string;
  commentId: string;
  kind: InboxActivityKind;
  actorType: string;
  actorId: string;
  recipientUserId: string;
  excerpt: string;
  createdAt: number;
}

export interface SetInboxItemReadInput {
  projectId: string;
  userId: string;
  taskId: string;
  /** The handoff being marked; a newer handoff stays unread. */
  itemId: string;
  read: boolean;
  now: number;
}

export interface SetInboxItemArchivedInput {
  projectId: string;
  userId: string;
  taskId: string;
  /** The handoff being archived; a newer handoff comes back. */
  itemId: string;
  archived: boolean;
  now: number;
}

export interface SetInboxItemSnoozedInput {
  projectId: string;
  userId: string;
  taskId: string;
  /** The handoff being snoozed; a newer handoff wakes the member. */
  itemId: string;
  /** Epoch ms when the item returns; null ends the snooze now. */
  until: number | null;
  now: number;
}

export interface InboxStore {
  getInboxNotificationPreferences(
    projectId: string,
    userId: string,
  ): Promise<InboxNotificationPreferences | null>;
  setInboxNotificationPreferences(
    projectId: string,
    userId: string,
    preferences: InboxNotificationPreferences,
    now: number,
  ): Promise<InboxNotificationPreferences>;
  listInboxItemStates(
    projectId: string,
    userId: string,
    taskIds: readonly string[],
  ): Promise<InboxItemState[]>;
  setInboxItemRead(input: SetInboxItemReadInput): Promise<void>;
  setInboxItemArchived(input: SetInboxItemArchivedInput): Promise<void>;
  setInboxItemSnoozed(input: SetInboxItemSnoozedInput): Promise<void>;
  /** Replace each member's latest comment activity on a task. */
  recordInboxActivities(inputs: readonly RecordInboxActivityInput[]): Promise<void>;
  /** Latest comment activity per task for one member, newest first. */
  listInboxActivities(
    projectId: string,
    userId: string,
    taskIds?: readonly string[],
  ): Promise<InboxActivity[]>;
}
