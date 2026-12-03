export function formatDate(ms: number | string): string {
  try {
    return new Intl.DateTimeFormat('en', {
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).format(new Date(ms));
  } catch {
    return String(ms);
  }
}

export function formatDuration(startedAt: number, finishedAt: number | null): string {
  if (!finishedAt) return 'running';
  const seconds = Math.max(0, (finishedAt - startedAt) / 1000);
  return seconds >= 60 ? `${(seconds / 60).toFixed(1)}m` : `${seconds.toFixed(1)}s`;
}

export function formatBytes(bytes: number | null | undefined, emptyLabel = 'N/A'): string {
  if (!bytes || bytes <= 0) return emptyLabel;
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value.toFixed(index === 0 ? 0 : 1)} ${units[index] ?? 'B'}`;
}

export function formatLatency(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '-';
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${ms.toFixed(0)}ms`;
}

export function formatMoney(value: number | undefined): string {
  return value === undefined ? '-' : `$${value.toFixed(value >= 1 ? 2 : 4)}`;
}

export function prettyJson(value: unknown): string {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return '-';
    try {
      return JSON.stringify(JSON.parse(trimmed), null, 2);
    } catch {
      return value;
    }
  }
  return JSON.stringify(value, null, 2);
}
