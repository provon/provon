import type { ConversationTraceSnapshot } from '@provon/observability/conversation/trace-snapshot';

type UserSnapshot = Pick<ConversationTraceSnapshot, 'user'>;

const USER_KEY_PREFIX = 'user:';

export function normalizeObservedUserRouteId(value: string | null | undefined): string | null {
  const text = value?.trim();
  if (!text) return null;
  if (isPlaceholderObservedUserId(text)) return null;
  if (text.startsWith(USER_KEY_PREFIX)) {
    const userId = text.slice(USER_KEY_PREFIX.length).trim();
    return userId.length > 0 ? userId : null;
  }
  return text.includes(':') ? null : text;
}

export function observedUserRouteIdFromSnapshot(snapshot: UserSnapshot): string | null {
  return normalizeObservedUserRouteId(snapshot.user?.id);
}

export function observedUserLabelFromSnapshot(snapshot: UserSnapshot): string | null {
  const labels = [
    snapshot.user?.name,
    snapshot.user?.full_name,
    snapshot.user?.email,
    snapshot.user?.id,
  ];
  return labels.find((value): value is string => Boolean(value?.trim())) ?? null;
}

function isPlaceholderObservedUserId(value: string): boolean {
  const normalized = value.toLowerCase();
  return (
    normalized === 'anonymous' ||
    normalized === 'anonymous / uninstrumented' ||
    normalized === 'unlinked' ||
    normalized === '—'
  );
}
