import { INBOX_ITEM_KINDS, type InboxItemKind } from './inbox.js';

/** Project-level notification preferences for tasks that enter the inbox. */

export const INBOX_NOTIFICATION_SCOPES = ['mine', 'project'] as const;

export type InboxNotificationScope = (typeof INBOX_NOTIFICATION_SCOPES)[number];

export interface InboxNotificationPreferences {
  /**
   * `mine` alerts for handoffs on tasks this user dispatched plus comment
   * activity addressed to them; `project` covers every task's handoffs.
   */
  scope: InboxNotificationScope;
  kinds: Record<InboxItemKind, boolean>;
  /** Whether the client may use OS/browser notifications when the workbench is open. */
  system: boolean;
}

export function defaultInboxNotificationPreferences(): InboxNotificationPreferences {
  return {
    scope: 'mine',
    kinds: {
      answer: true,
      unblock: true,
      reconnect: true,
      decide: true,
      review: true,
      mention: true,
      reply: true,
      comment: true,
    },
    system: false,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Normalize untrusted preference input over the defaults. Returns null when a
 * present field has the wrong type or an unknown enum value.
 */
export function parseInboxNotificationPreferences(
  value: unknown,
): InboxNotificationPreferences | null {
  if (!isRecord(value)) return null;
  const preferences = defaultInboxNotificationPreferences();

  if (value['scope'] !== undefined) {
    if (value['scope'] !== 'mine' && value['scope'] !== 'project') return null;
    preferences.scope = value['scope'];
  }
  if (value['system'] !== undefined) {
    if (typeof value['system'] !== 'boolean') return null;
    preferences.system = value['system'];
  }
  if (value['kinds'] !== undefined) {
    if (!isRecord(value['kinds'])) return null;
    for (const kind of INBOX_ITEM_KINDS) {
      const entry = value['kinds'][kind];
      if (entry === undefined) continue;
      if (typeof entry !== 'boolean') return null;
      preferences.kinds[kind] = entry;
    }
    for (const key of Object.keys(value['kinds'])) {
      if (!(INBOX_ITEM_KINDS as readonly string[]).includes(key)) return null;
    }
  }
  return preferences;
}
