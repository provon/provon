import { INBOX_VIEWS, type InboxItemTarget, type InboxView } from '@provon/inbox/inbox';
import {
  parseInboxNotificationPreferences,
  type InboxNotificationPreferences,
} from '@provon/inbox/inbox-notifications';
import { badRequestResponse } from '../http/hono/responses.js';
import { optionalString } from '../http/request/payload.js';

const MAX_ITEM_ID_LENGTH = 256;
const MAX_TASK_ID_LENGTH = 256;
const MAX_BATCH_ITEMS = 100;

export function parseInboxViewQuery(url: URL): InboxView | Response {
  const raw = url.searchParams.get('view');
  if (raw === null || raw === '') return 'inbox';
  if ((INBOX_VIEWS as readonly string[]).includes(raw)) return raw as InboxView;
  return badRequestResponse('Invalid inbox view.', 'INVALID_VIEW');
}

export function parseInboxNotificationPreferencesBody(
  body: Record<string, unknown>,
): InboxNotificationPreferences | Response {
  const preferences = parseInboxNotificationPreferences(body);
  if (!preferences) {
    return badRequestResponse('Invalid notification preferences.', 'INVALID_PREFERENCES');
  }
  return preferences;
}

export function parseInboxItemReadBody(
  body: Record<string, unknown>,
): { itemId: string; read: boolean } | Response {
  const itemId = parseItemId(body);
  if (itemId instanceof Response) return itemId;
  const read = body['read'] === undefined ? true : body['read'];
  if (typeof read !== 'boolean') {
    return badRequestResponse('read must be a boolean.', 'INVALID_FIELD');
  }
  return { itemId, read };
}

export function parseInboxItemArchivedBody(
  body: Record<string, unknown>,
): { itemId: string; archived: boolean } | Response {
  const itemId = parseItemId(body);
  if (itemId instanceof Response) return itemId;
  const archived = body['archived'] === undefined ? true : body['archived'];
  if (typeof archived !== 'boolean') {
    return badRequestResponse('archived must be a boolean.', 'INVALID_FIELD');
  }
  return { itemId, archived };
}

export function parseInboxItemSnoozedBody(
  body: Record<string, unknown>,
): { itemId: string; until: number | null } | Response {
  const itemId = parseItemId(body);
  if (itemId instanceof Response) return itemId;
  const until = body['until'];
  if (until !== null && (typeof until !== 'number' || !Number.isFinite(until))) {
    return badRequestResponse('until must be a timestamp or null.', 'INVALID_FIELD');
  }
  return { itemId, until };
}

export function parseInboxItemsReadBody(
  body: Record<string, unknown>,
): { items: InboxItemTarget[]; read: boolean } | Response {
  const items = parseItemTargets(body['items']);
  if (items instanceof Response) return items;
  const read = body['read'] === undefined ? true : body['read'];
  if (typeof read !== 'boolean') {
    return badRequestResponse('read must be a boolean.', 'INVALID_FIELD');
  }
  return { items, read };
}

export function parseInboxItemsArchivedBody(
  body: Record<string, unknown>,
): { items: InboxItemTarget[]; archived: boolean } | Response {
  const items = parseItemTargets(body['items']);
  if (items instanceof Response) return items;
  const archived = body['archived'] === undefined ? true : body['archived'];
  if (typeof archived !== 'boolean') {
    return badRequestResponse('archived must be a boolean.', 'INVALID_FIELD');
  }
  return { items, archived };
}

function parseItemId(body: Record<string, unknown>): string | Response {
  const itemId = optionalString(body['item_id']);
  if (!itemId || itemId.length > MAX_ITEM_ID_LENGTH) {
    return badRequestResponse('item_id is required.', 'FIELD_REQUIRED');
  }
  return itemId;
}

function parseItemTargets(value: unknown): InboxItemTarget[] | Response {
  if (!Array.isArray(value) || value.length === 0) {
    return badRequestResponse('items must be a non-empty array.', 'INVALID_FIELD');
  }
  if (value.length > MAX_BATCH_ITEMS) {
    return badRequestResponse(
      `items cannot contain more than ${MAX_BATCH_ITEMS} entries.`,
      'INVALID_FIELD',
    );
  }
  const targets: InboxItemTarget[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return badRequestResponse('Each entry in items must be an object.', 'INVALID_FIELD');
    }
    const record = entry as Record<string, unknown>;
    const taskId = optionalString(record['task_id']);
    const itemId = optionalString(record['item_id']);
    if (!taskId || taskId.length > MAX_TASK_ID_LENGTH) {
      return badRequestResponse('task_id is required for each item.', 'FIELD_REQUIRED');
    }
    if (!itemId || itemId.length > MAX_ITEM_ID_LENGTH) {
      return badRequestResponse('item_id is required for each item.', 'FIELD_REQUIRED');
    }
    targets.push({ taskId, itemId });
  }
  return targets;
}
