import type { AgentTaskStage } from '@provon/tasks/tasks';

/**
 * Project inbox domain: one row per task that needs a person's attention.
 *
 * An inbox item is either a derived handoff from task state — why it stopped,
 * what was confirmed saved, and what someone can do next — or the latest
 * comment activity addressed to the member: a mention, a reply to their
 * comment, or a comment on a task they follow. Items follow the task's current
 * stage, latest run, and latest activity, so a task that moved on stops needing
 * anyone. What a member changes is only how they handled the current item:
 * read, archived, or snoozed until a later time. A new handoff or activity has
 * a new item id, so it arrives unread and unarchived; handoffs and direct
 * mentions wake a snoozed task, while routine comments wait for the snooze.
 */

export const INBOX_HANDOFF_KINDS = ['answer', 'unblock', 'reconnect', 'decide', 'review'] as const;

export const INBOX_ACTIVITY_KINDS = ['mention', 'reply', 'comment'] as const;

export const INBOX_ITEM_KINDS = [...INBOX_HANDOFF_KINDS, ...INBOX_ACTIVITY_KINDS] as const;

export type InboxHandoffKind = (typeof INBOX_HANDOFF_KINDS)[number];

export type InboxActivityKind = (typeof INBOX_ACTIVITY_KINDS)[number];

export type InboxItemKind = (typeof INBOX_ITEM_KINDS)[number];

export const INBOX_VIEWS = ['inbox', 'snoozed', 'archived'] as const;

export type InboxView = (typeof INBOX_VIEWS)[number];

/** How far ahead a member can snooze an inbox item. */
export const MAX_INBOX_SNOOZE_MS = 366 * 24 * 60 * 60 * 1000;

export interface InboxItemProgress {
  /** The kind of progress, such as `commit` or `report`. */
  label: string;
  /** The confirmed progress value, formatted for display. */
  value: string;
}

export interface InboxItem {
  /** Identity of this handoff or comment; changes when the task needs something new. */
  id: string;
  kind: InboxItemKind;
  /** When this handoff or comment activity began. */
  since: number;
  /** One action-oriented line describing what a person needs to do. */
  headline: string;
  /** Supporting context or guidance; null when the headline is enough. */
  guidance: string | null;
  /** Last confirmed progress reported by the runtime; empty when unknown. */
  progress: InboxItemProgress[];
  /** Whether continuing reuses the previous session/context; null when unknown. */
  continuesContext: boolean | null;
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

export interface InboxTask {
  stage: AgentTaskStage;
  updated_at: number;
  open_question: { id: string; asked_at: number } | null;
  latest_run: {
    id: string;
    completed_at: number | null;
    failure_reason: string | null;
    result: Record<string, unknown> | null;
  } | null;
}

export interface InboxRunner {
  online: boolean;
  last_seen_at: number;
  device_name?: string | null;
}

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

function commitId(value: unknown): string | null {
  return typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(value)
    ? value.toLowerCase()
    : null;
}

function progressFor(result: Record<string, unknown> | null): InboxItemProgress[] {
  const head = commitId(result?.['head_commit']);
  const base = commitId(result?.['base_commit']);
  return head && base && head !== base ? [{ label: 'commit', value: head.slice(0, 12) }] : [];
}

function continuesContextFor(result: Record<string, unknown> | null): boolean | null {
  const session = result?.['agent_session_id'];
  return typeof session === 'string' && session.trim().length > 0 ? true : null;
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
 * the member also has comment activity on the task, the newer of the handoff
 * and the activity represents the row; a tie keeps the actionable handoff.
 */
export function inboxItemForTask(
  task: InboxTask,
  runner?: InboxRunner | null,
  activity?: InboxTaskActivity | null,
): InboxItem | null {
  const handoff = inboxHandoffItemForTask(task, runner);
  if (!activity) return handoff;
  const fromActivity = inboxActivityItem(activity.activity, activity.actorLabel);
  if (!handoff || fromActivity.since > handoff.since) return fromActivity;
  return handoff;
}

function inboxHandoffItemForTask(task: InboxTask, runner?: InboxRunner | null): InboxItem | null {
  const run = task.latest_run;
  if (!run) return null;
  const progress = progressFor(run.result);
  const continuesContext = continuesContextFor(run.result);

  if (task.stage === 'working' && runner?.online === false) {
    const device = runner.device_name?.trim();
    return {
      id: `${run.id}:offline:${runner.last_seen_at}`,
      kind: 'reconnect',
      since: runner.last_seen_at,
      headline: 'Reconnect to continue',
      guidance: device
        ? `${device} went offline while this task was running. Bring it back online and check the last run before continuing.`
        : 'The runner went offline while this task was running. Bring it back online and check the last run before continuing.',
      progress,
      continuesContext,
    };
  }
  if (task.stage === 'review') {
    return {
      id: `${run.id}:review`,
      kind: 'review',
      since: run.completed_at ?? task.updated_at,
      headline: 'Review the result to finish',
      guidance: 'Accept the result or request changes below.',
      progress: [],
      continuesContext,
    };
  }
  if (task.stage !== 'needs_input') return null;

  const question = task.open_question;
  const shared = {
    since: question?.asked_at ?? run.completed_at ?? task.updated_at,
    progress,
    continuesContext,
  };
  if (question) {
    return {
      ...shared,
      id: question.id,
      kind: 'answer',
      headline: 'The agent needs your answer',
      guidance: 'Answer below to let the task continue.',
    };
  }
  switch (run.failure_reason) {
    case 'git_push_authentication': {
      const device = runner?.device_name?.trim();
      return {
        ...shared,
        id: run.id,
        kind: 'unblock',
        headline: 'Restore Git push access to continue',
        guidance: device
          ? `Git push was rejected on ${device}. Restore access there, then continue the task.`
          : 'Git push was rejected because the credentials were not accepted. Restore access, then continue the task.',
      };
    }
    case 'lease_expired':
    case 'runner_shutdown':
    case 'runner_restarted':
      return {
        ...shared,
        id: run.id,
        kind: 'reconnect',
        headline: 'Check the last run before continuing',
        guidance:
          'The runner stopped reporting before the task finished. Check that it is online and verify any unfinished external action before continuing.',
      };
    case 'source_folder_unavailable':
      return {
        ...shared,
        id: run.id,
        kind: 'unblock',
        headline: 'Make the source folder available to continue',
        guidance:
          "The runner could not open the task's source folder. Restore it on the runner, then continue the task.",
      };
    default:
      return {
        ...shared,
        id: run.id,
        kind: 'decide',
        headline: 'Decide how to continue',
        guidance:
          'The task stopped before finishing. Review the last run and check the outcome of any unfinished external action before continuing.',
      };
  }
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
