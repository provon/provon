import { formatRelativeTime } from './time-format';

/** Compact short time label like "39m", "9h", "3d", "2w". */
export function formatShortTime(timestamp: number, nowMs: number = Date.now()): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return '';
  const deltaMinutes = Math.max(0, Math.round((nowMs - timestamp) / 60_000));
  if (deltaMinutes < 1) return 'now';
  if (deltaMinutes < 60) return `${deltaMinutes}m`;
  const hours = Math.round(deltaMinutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days}d`;
  const weeks = Math.round(days / 7);
  if (weeks < 8) return `${weeks}w`;
  return `${Math.round(days / 30)}mo`;
}

export function formatTimeAria(timestamp: number, nowMs: number = Date.now()): string {
  return formatRelativeTime(timestamp, nowMs);
}
