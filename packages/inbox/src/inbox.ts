import {
  TASK_ATTENTION_KINDS,
  type TaskAttention,
  type TaskAttentionKind,
  type TaskAttentionProgress,
  type TaskAttentionSubject,
  type TaskRunnerPresence,
} from '@provon/tasks/tasks';
import { deriveTaskAttention } from '@provon/tasks/task-attention';

/**
 * Project inbox domain: one row per task that needs a person's attention.
 *
 * An inbox item is either a task attention item — why it stopped, what was
 * confirmed saved, and what someone can do next — or the latest comment
 * activity addressed to the member: a mention, a reply to their comment, or a
 * comment on a task they follow. Items follow the task's current stage, latest
 * run, and latest activity, so a task that moved on stops needing anyone. What
 * a member changes is only how they handled the current item: read, archived,
 * or snoozed until a later time. A new attention item or activity has a new
 * item id, so it arrives unread and unarchived; handoffs and direct mentions
 * wake a snoozed task, while routine comments wait for the snooze.
 */

export const INBOX_HANDOFF_KINDS = TASK_ATTENTION_KINDS;

export const INBOX_ACTIVITY_KINDS = ['mention', 'reply', 'comment'] as const;

export const INBOX_ITEM_KINDS = [...INBOX_HANDOFF_KINDS, ...INBOX_ACTIVITY_KINDS] as const;

export type InboxHandoffKind = TaskAttentionKind;

export type InboxActivityKind = (typeof INBOX_ACTIVITY_KINDS)[number];

export type InboxItemKind = (typeof INBOX_ITEM_KINDS)[number];

export const INBOX_VIEWS = ['inbox', 'snoozed', 'archived'] as const;

export type InboxView = (typeof INBOX_VIEWS)[number];

/** How far ahead a member can snooze an inbox item. */
export const MAX_INBOX_SNOOZE_MS = 366 * 24 * 60 * 60 * 1000;

export type InboxItemProgress = TaskAttentionProgress;

export interface InboxItem extends Omit<TaskAttention, 'kind'> {
  kind: InboxItemKind;
}

/** One task in a member's inbox, with that member's handling of its current item. */
export interface InboxEntry {
  taskId: string;
  taskTitle: string;
  item: InboxItem;
  read: boolean;
  /** Set on snoozed entries; null otherwise. */
  snoozedUntil: number | null;
}

/** Per-view counts across the member's derived inbox entries. */
export interface InboxCounts {
  inbox: number;
  unread: number;
  snoozed: number;
  archived: number;
}

/** Identifies one specific inbox item on a task so newer items stay untouched. */
export interface InboxItemTarget {
  taskId: string;
  itemId: string;
}

/** Per-member handling of one task's current inbox item. */
export interface InboxItemState {
  taskId: string;
  /** Id of the item the member last read. */
  readItemId: string | null;
  /** Id of the item the member archived. */
  archivedItemId: string | null;
  /** Id of the item the member snoozed. */
  snoozedItemId: string | null;
  /** When the snoozed item returns; null when not snoozed. */
  snoozedUntil: number | null;
}

export type InboxTask = TaskAttentionSubject;

export type InboxRunner = TaskRunnerPresence;

/** Latest comment activity on a task addressed to one member. */
export interface InboxActivity {
  taskId: string;
  /** The comment that carries the item; also the item id. */
  commentId: string;
  kind: InboxActivityKind;
  actorType: string;
  actorId: string;
  /** Collapsed preview of the comment body; empty for image-only comments. */
  excerpt: string;
  createdAt: number;
}

/** The activity context merged into a task's current inbox item. */
export interface InboxTaskActivity {
  activity: InboxActivity;
  /** Display label of the comment author. */
  actorLabel: string;
}

/** The inbox item a task's comment activity produces for one member. */
export function inboxActivityItem(activity: InboxActivity, actorLabel: string): InboxItem {
  const label = actorLabel.trim() || 'A teammate';
  return {
    id: activity.commentId,
    kind: activity.kind,
    since: activity.createdAt,
    headline: activityHeadline(activity.kind, label),
    guidance: activity.excerpt.trim() || null,
    progress: [],
    continuesContext: null,
  };
}

function activityHeadline(kind: InboxActivityKind, label: string): string {
  switch (kind) {
    case 'mention':
      return `${label} mentioned you`;
    case 'reply':
      return `${label} replied to your comment`;
    case 'comment':
      return `${label} commented on this task`;
  }
}

/**
 * The inbox item a task currently produces, or null when it needs no one. When
 * the member also has comment activity on the task, the newer of the attention
 * item and the activity represents the row; a tie keeps the actionable handoff.
 */
export function inboxItemForTask(
  task: InboxTask,
  runner?: InboxRunner | null,
  activity?: InboxTaskActivity | null,
): InboxItem | null {
  const attention = deriveTaskAttention({ task, runner: runner ?? null });
  if (!activity) return attention;
  const fromActivity = inboxActivityItem(activity.activity, activity.actorLabel);
  if (!attention || fromActivity.since > attention.since) return fromActivity;
  return attention;
}

export function isInboxItemRead(item: InboxItem, state?: InboxItemState | null): boolean {
  return state?.readItemId === item.id;
}

export function isInboxItemArchived(item: InboxItem, state?: InboxItemState | null): boolean {
  return state?.archivedItemId === item.id;
}

/** Whether a newer item on the task interrupts the member's active snooze. */
export function inboxItemWakesSnooze(item: InboxItem): boolean {
  return item.kind !== 'reply' && item.kind !== 'comment';
}

/** The time a snoozed item returns, or null when it is not snoozed now. */
export function inboxItemSnoozedUntil(
  item: InboxItem,
  state: InboxItemState | null | undefined,
  now: number,
): number | null {
  if (!state || state.snoozedItemId === null || state.snoozedUntil === null) return null;
  if (state.snoozedUntil <= now) return null;
  if (state.snoozedItemId === item.id) return state.snoozedUntil;
  return inboxItemWakesSnooze(item) ? null : state.snoozedUntil;
}

/** Which inbox view an item belongs to right now. */
export function inboxViewForItem(
  item: InboxItem,
  state: InboxItemState | null | undefined,
  now: number,
): InboxView {
  if (isInboxItemArchived(item, state)) return 'archived';
  if (inboxItemSnoozedUntil(item, state, now) !== null) return 'snoozed';
  return 'inbox';
}
