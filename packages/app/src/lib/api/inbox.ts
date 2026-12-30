import type { InboxCounts, InboxEntry, InboxItemTarget, InboxView } from '@provon/inbox/inbox';
import type { InboxNotificationPreferences } from '@provon/inbox/inbox-notifications';
import type { ApiClient } from './client';

export function listInbox(
  client: ApiClient,
  view: InboxView = 'inbox',
): Promise<{ items: InboxEntry[]; counts: InboxCounts }> {
  return client.get('/inbox', view === 'inbox' ? undefined : { view });
}

export function getInboxEntry(
  client: ApiClient,
  taskId: string,
): Promise<{ entry: InboxEntry | null }> {
  return client.get(`/inbox/tasks/${encodeURIComponent(taskId)}`);
}

export function getInboxNotificationPreferences(
  client: ApiClient,
): Promise<{ preferences: InboxNotificationPreferences }> {
  return client.get('/inbox/notifications');
}

export function updateInboxNotificationPreferences(
  client: ApiClient,
  preferences: InboxNotificationPreferences,
): Promise<{ preferences: InboxNotificationPreferences }> {
  return client.put('/inbox/notifications', preferences);
}

export function setInboxItemRead(
  client: ApiClient,
  taskId: string,
  itemId: string,
  read = true,
): Promise<{ ok: true }> {
  return client.post(`/inbox/tasks/${encodeURIComponent(taskId)}/read`, {
    item_id: itemId,
    read,
  });
}

export function setInboxItemsRead(
  client: ApiClient,
  items: readonly InboxItemTarget[],
  read = true,
): Promise<{ ok: true; updated: number }> {
  return client.post('/inbox/read', {
    items: items.map((item) => ({ task_id: item.taskId, item_id: item.itemId })),
    read,
  });
}

export function setInboxItemArchived(
  client: ApiClient,
  taskId: string,
  itemId: string,
  archived = true,
): Promise<{ ok: true }> {
  return client.post(`/inbox/tasks/${encodeURIComponent(taskId)}/archive`, {
    item_id: itemId,
    archived,
  });
}

export function setInboxItemsArchived(
  client: ApiClient,
  items: readonly InboxItemTarget[],
  archived = true,
): Promise<{ ok: true; updated: number }> {
  return client.post('/inbox/archive', {
    items: items.map((item) => ({ task_id: item.taskId, item_id: item.itemId })),
    archived,
  });
}

export function snoozeInboxItem(
  client: ApiClient,
  taskId: string,
  itemId: string,
  until: number | null,
): Promise<{ ok: true }> {
  return client.post(`/inbox/tasks/${encodeURIComponent(taskId)}/snooze`, {
    item_id: itemId,
    until,
  });
}
