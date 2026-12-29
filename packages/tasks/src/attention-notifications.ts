import { TASK_ATTENTION_KINDS, type TaskAttentionKind } from './task-attention.js';

/** Project-level notification preferences for tasks that enter Needs you. */

export const TASK_ATTENTION_NOTIFICATION_SCOPES = ['mine', 'project'] as const;

export type TaskAttentionNotificationScope = (typeof TASK_ATTENTION_NOTIFICATION_SCOPES)[number];

export interface AttentionNotificationPreferences {
  /** `mine` alerts only for tasks this user dispatched; `project` covers every task. */
  scope: TaskAttentionNotificationScope;
  kinds: Record<TaskAttentionKind, boolean>;
  /** Whether the client may use OS/browser notifications when the workbench is open. */
  system: boolean;
}

export function defaultAttentionNotificationPreferences(): AttentionNotificationPreferences {
  return {
    scope: 'mine',
    kinds: { answer: true, unblock: true, reconnect: true, decide: true, review: true },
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
export function parseAttentionNotificationPreferences(
  value: unknown,
): AttentionNotificationPreferences | null {
  if (!isRecord(value)) return null;
  const preferences = defaultAttentionNotificationPreferences();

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
    for (const kind of TASK_ATTENTION_KINDS) {
      const entry = value['kinds'][kind];
      if (entry === undefined) continue;
      if (typeof entry !== 'boolean') return null;
      preferences.kinds[kind] = entry;
    }
    for (const key of Object.keys(value['kinds'])) {
      if (!(TASK_ATTENTION_KINDS as readonly string[]).includes(key)) return null;
    }
  }
  return preferences;
}
