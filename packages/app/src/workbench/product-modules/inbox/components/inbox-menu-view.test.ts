import { describe, expect, it } from 'vitest';
import { INBOX_ITEM_KINDS, type InboxEntry } from '@provon/inbox/inbox';
import {
  INBOX_KIND_META,
  formatInboxBadgeCount,
  formatSnoozeReturnLabel,
  freshInboxEntries,
  inboxEntryGuidancePreview,
  inboxNotificationTitle,
  inboxSnoozePresets,
  orderInboxEntries,
} from './inbox-menu-view';

function entry(
  id: string,
  kind: InboxEntry['item']['kind'],
  since: number,
  options: { read?: boolean; guidance?: string | null } = {},
): InboxEntry {
  return {
    taskId: `task-${id}`,
    taskTitle: 'Fix the failing test',
    item: {
      id,
      kind,
      since,
      headline: 'Headline',
      guidance: options.guidance ?? null,
      progress: [],
      continuesContext: null,
    },
    read: options.read ?? false,
    snoozedUntil: null,
  };
}

describe('inbox menu view', () => {
  it('computes smart snooze presets relative to morning, afternoon and weekend', () => {
    const morning = new Date(2026, 11, 30, 10, 15, 0).getTime(); // Wed 10:15
    const morningPresets = inboxSnoozePresets(morning);
    expect(morningPresets.map((preset) => preset.id)).toEqual([
      'hour',
      'later_today',
      'tomorrow_morning',
      'next_week',
    ]);
    expect(morningPresets[0]!.until).toBe(morning + 60 * 60 * 1000);
    expect(new Date(morningPresets[1]!.until).getHours()).toBe(18);
    expect(new Date(morningPresets[2]!.until).getHours()).toBe(9);
    expect(new Date(morningPresets[3]!.until).getDay()).toBe(1);

    const evening = new Date(2026, 11, 30, 22, 30, 0).getTime(); // Wed 22:30
    expect(inboxSnoozePresets(evening).map((preset) => preset.id)).toEqual([
      'hour',
      'tomorrow_morning',
      'next_week',
    ]);

    const sundayNight = new Date(2026, 11, 27, 21, 0, 0).getTime(); // Sun 21:00
    const sundayPresets = inboxSnoozePresets(sundayNight);
    const tomorrow = sundayPresets.find((preset) => preset.id === 'tomorrow_morning')!;
    const nextWeek = sundayPresets.find((preset) => preset.id === 'next_week')!;
    expect(nextWeek.until - tomorrow.until).toBeGreaterThanOrEqual(6 * 24 * 60 * 60 * 1000);
  });

  it('formats snooze return labels clearly', () => {
    const now = new Date(2026, 11, 30, 10, 0, 0).getTime();
    expect(formatSnoozeReturnLabel(now - 1_000, now)).toBe('Returning soon');
    expect(formatSnoozeReturnLabel(now + 25 * 60 * 1000, now)).toBe('Returns in 25m');
    expect(formatSnoozeReturnLabel(new Date(2026, 11, 30, 18, 0, 0).getTime(), now)).toBe(
      'Returns today 18:00',
    );
    expect(formatSnoozeReturnLabel(new Date(2026, 11, 31, 9, 0, 0).getTime(), now)).toBe(
      'Returns tomorrow 09:00',
    );
  });

  it('orders unread above read only in the inbox view', () => {
    const read = entry('r1', 'reconnect', 5_000, { read: true });
    const unreadA = entry('u1', 'answer', 4_000);
    const unreadB = entry('u2', 'review', 3_000);

    expect(orderInboxEntries([read, unreadA, unreadB], 'inbox')).toEqual([unreadA, unreadB, read]);
    expect(orderInboxEntries([unreadA, read, unreadB], 'snoozed')).toEqual([
      unreadA,
      read,
      unreadB,
    ]);
  });

  it('shows comment excerpts only for activity kinds', () => {
    expect(
      inboxEntryGuidancePreview(entry('h1', 'unblock', 1, { guidance: 'Restore Git push.' })),
    ).toBeNull();
    expect(
      inboxEntryGuidancePreview(entry('c1', 'mention', 1, { guidance: ' Can you check this? ' })),
    ).toBe('Can you check this?');
    expect(inboxEntryGuidancePreview(entry('c2', 'comment', 1, { guidance: '   ' }))).toBeNull();
  });

  it('caps badge counts at 99+', () => {
    expect(formatInboxBadgeCount(4)).toBe('4');
    expect(formatInboxBadgeCount(99)).toBe('99');
    expect(formatInboxBadgeCount(124)).toBe('99+');
  });

  it('selects fresh entries that are unseen, recent and enabled', () => {
    const entries = [
      entry('old', 'answer', 1_000),
      entry('seen', 'answer', 5_000),
      entry('muted', 'review', 5_000),
      entry('fresh', 'unblock', 5_000),
    ];
    const fresh = freshInboxEntries(entries, {
      seen: new Set(['seen']),
      kinds: {
        answer: true,
        unblock: true,
        reconnect: true,
        decide: true,
        review: false,
        mention: true,
        reply: true,
        comment: true,
      },
      cutoff: 4_000,
    });
    expect(fresh.map((candidate) => candidate.item.id)).toEqual(['fresh']);
  });

  it('names alerts and defines kind labels for every inbox item kind', () => {
    for (const kind of INBOX_ITEM_KINDS) {
      expect(inboxNotificationTitle(kind)).toBeTruthy();
      expect(INBOX_KIND_META[kind].label).toBeTruthy();
    }
  });
});
