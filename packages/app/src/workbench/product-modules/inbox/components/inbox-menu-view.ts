import {
  INBOX_HANDOFF_KINDS,
  type InboxEntry,
  type InboxItemKind,
  type InboxView,
} from '@provon/inbox/inbox';
import { formatTaskTimestamp } from '../../tasks/components/task-view';

export type InboxSnoozePresetId = 'hour' | 'later_today' | 'tomorrow_morning' | 'next_week';

export interface InboxSnoozePreset {
  id: InboxSnoozePresetId;
  label: string;
  until: number;
  hint: string;
}

export interface InboxKindMeta {
  label: string;
}

const HANDOFF_KIND_SET: ReadonlySet<InboxItemKind> = new Set(INBOX_HANDOFF_KINDS);

/** Short label for each inbox item kind, shown beside its row icon. */
export const INBOX_KIND_META: Record<InboxItemKind, InboxKindMeta> = {
  answer: { label: 'Needs answer' },
  unblock: { label: 'Blocked' },
  reconnect: { label: 'Offline' },
  decide: { label: 'Stopped' },
  review: { label: 'Review' },
  mention: { label: 'Mention' },
  reply: { label: 'Reply' },
  comment: { label: 'Comment' },
};

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const WEEKDAY_FORMAT = new Intl.DateTimeFormat('en', { weekday: 'short' });
const MONTH_DAY_FORMAT = new Intl.DateTimeFormat('en', { month: 'short', day: '2-digit' });

function padTwo(value: number): string {
  return String(value).padStart(2, '0');
}

function formatClock(date: Date): string {
  return `${padTwo(date.getHours())}:${padTwo(date.getMinutes())}`;
}

function isSameLocalDay(left: Date, right: Date): boolean {
  return (
    left.getFullYear() === right.getFullYear() &&
    left.getMonth() === right.getMonth() &&
    left.getDate() === right.getDate()
  );
}

/** Compact local return-time hint shown beside each snooze preset. */
export function formatSnoozePresetHint(until: number, now: number): string {
  const target = new Date(until);
  const current = new Date(now);
  const clock = formatClock(target);
  if (isSameLocalDay(target, current)) return clock;
  if (until - now < 6 * DAY_MS) return `${WEEKDAY_FORMAT.format(target)} ${clock}`;
  return `${MONTH_DAY_FORMAT.format(target)} ${clock}`;
}

/** Human-friendly return label shown on snoozed rows. */
export function formatSnoozeReturnLabel(until: number, now: number): string {
  const diff = until - now;
  if (diff <= 0) return 'Returning soon';
  if (diff < HOUR_MS) return `Returns in ${Math.max(1, Math.ceil(diff / 60_000))}m`;
  const target = new Date(until);
  const current = new Date(now);
  if (isSameLocalDay(target, current)) return `Returns today ${formatClock(target)}`;
  const tomorrow = new Date(current);
  tomorrow.setDate(current.getDate() + 1);
  if (isSameLocalDay(target, tomorrow)) return `Returns tomorrow ${formatClock(target)}`;
  return `Returns ${formatTaskTimestamp(until)}`;
}

/** Relative, calendar-aware snooze presets matching Linear / Superhuman conventions. */
export function inboxSnoozePresets(now: number): InboxSnoozePreset[] {
  const current = new Date(now);
  const presets: InboxSnoozePreset[] = [];

  const inOneHour = now + HOUR_MS;
  presets.push({
    id: 'hour',
    label: 'In 1 hour',
    until: inOneHour,
    hint: formatSnoozePresetHint(inOneHour, now),
  });

  if (current.getHours() < 16) {
    const laterToday = new Date(current);
    laterToday.setHours(18, 0, 0, 0);
    if (laterToday.getTime() - now > 2 * HOUR_MS) {
      presets.push({
        id: 'later_today',
        label: 'Later today',
        until: laterToday.getTime(),
        hint: formatSnoozePresetHint(laterToday.getTime(), now),
      });
    }
  }

  const tomorrowMorning = new Date(current);
  tomorrowMorning.setDate(current.getDate() + 1);
  tomorrowMorning.setHours(9, 0, 0, 0);
  if (tomorrowMorning.getTime() - now > 2 * HOUR_MS) {
    presets.push({
      id: 'tomorrow_morning',
      label: 'Tomorrow morning',
      until: tomorrowMorning.getTime(),
      hint: formatSnoozePresetHint(tomorrowMorning.getTime(), now),
    });
  }

  const nextMonday = new Date(current);
  const day = current.getDay();
  const daysUntilMonday = (8 - day) % 7 || 7;
  nextMonday.setDate(current.getDate() + daysUntilMonday);
  nextMonday.setHours(9, 0, 0, 0);
  // Keep "Next week" genuinely distinct from "Tomorrow morning" on weekends.
  if (nextMonday.getTime() - now < 3 * DAY_MS) {
    nextMonday.setDate(nextMonday.getDate() + 7);
  }
  presets.push({
    id: 'next_week',
    label: 'Next week',
    until: nextMonday.getTime(),
    hint: formatSnoozePresetHint(nextMonday.getTime(), now),
  });

  return presets;
}

export function isInboxHandoffKind(kind: InboxItemKind): boolean {
  return HANDOFF_KIND_SET.has(kind);
}

/** Shows the comment excerpt preview for activity rows without repeating verbose handoff copy. */
export function inboxEntryGuidancePreview(entry: InboxEntry): string | null {
  if (isInboxHandoffKind(entry.item.kind)) return null;
  const trimmed = entry.item.guidance?.trim();
  return trimmed ? trimmed : null;
}

export function formatInboxBadgeCount(count: number): string {
  return count > 99 ? '99+' : String(count);
}

export function inboxEntryKey(entry: Pick<InboxEntry, 'taskId' | 'item'>): string {
  return `${entry.taskId}:${entry.item.id}`;
}

/**
 * Inbox rows keep unread items above read ones so nothing needing attention
 * hides beneath an already-read item. Other views keep server order.
 */
export function orderInboxEntries(entries: readonly InboxEntry[], view: InboxView): InboxEntry[] {
  if (view !== 'inbox') return [...entries];
  const unread = entries.filter((entry) => !entry.read);
  const read = entries.filter((entry) => entry.read);
  return [...unread, ...read];
}

export function inboxNotificationTitle(kind: InboxItemKind): string {
  switch (kind) {
    case 'answer':
      return 'A task needs your answer';
    case 'unblock':
      return 'A task needs access to continue';
    case 'reconnect':
      return 'A task needs you to reconnect';
    case 'decide':
      return 'A task stopped and needs your decision';
    case 'review':
      return 'A task is ready for review';
    case 'mention':
      return 'You were mentioned in a task';
    case 'reply':
      return 'Someone replied to your comment';
    case 'comment':
      return 'A task you follow has a new comment';
  }
}

/** Entries that should raise a system or in-app alert right now. */
export function freshInboxEntries(
  entries: readonly InboxEntry[],
  options: {
    seen: ReadonlySet<string>;
    kinds: Readonly<Record<InboxItemKind, boolean>>;
    cutoff: number;
  },
): InboxEntry[] {
  return entries.filter(
    ({ item }) =>
      item.since >= options.cutoff &&
      !options.seen.has(item.id) &&
      options.kinds[item.kind] !== false,
  );
}
