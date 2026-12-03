/** Render an epoch-millis timestamp as a short, human relative label. */
export function formatRelativeTime(timestamp: number, nowMs: number = Date.now()): string {
  if (!Number.isFinite(timestamp)) return '';
  const deltaSeconds = Math.round((timestamp - nowMs) / 1_000);
  const formatter = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
  const ranges = [
    { unit: 'year', seconds: 31_536_000 },
    { unit: 'month', seconds: 2_592_000 },
    { unit: 'week', seconds: 604_800 },
    { unit: 'day', seconds: 86_400 },
    { unit: 'hour', seconds: 3_600 },
    { unit: 'minute', seconds: 60 },
  ] as const;
  for (const range of ranges) {
    if (Math.abs(deltaSeconds) >= range.seconds) {
      return formatter.format(Math.round(deltaSeconds / range.seconds), range.unit);
    }
  }
  return formatter.format(deltaSeconds, 'second');
}
