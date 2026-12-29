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

function isPlaceholderObservedUserId(value: string): boolean {
  const normalized = value.toLowerCase();
  return (
    normalized === 'anonymous' ||
    normalized === 'anonymous / uninstrumented' ||
    normalized === 'unlinked' ||
    normalized === '—'
  );
}
