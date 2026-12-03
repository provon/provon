export function parseRetryAfterMs(
  headers: Headers | null | undefined,
  nowMs = Date.now(),
): number | null {
  if (!headers) return null;

  const retryAfterMsValue = firstHeader(headers, ['retry-after-ms', 'x-ms-retry-after-ms']);
  if (retryAfterMsValue !== null) return parseNonNegativeInteger(retryAfterMsValue);

  const retryAfter = headers.get('retry-after');
  if (!retryAfter) return null;

  const seconds = parseNonNegativeInteger(retryAfter);
  if (seconds !== null) return seconds * 1000;

  const timestamp = Date.parse(retryAfter);
  if (!Number.isFinite(timestamp)) return null;
  return Math.max(0, timestamp - nowMs);
}

function firstHeader(headers: Headers, names: readonly string[]): string | null {
  for (const name of names) {
    const value = headers.get(name);
    if (value) return value;
  }
  return null;
}

function parseNonNegativeInteger(value: string): number | null {
  const parsed = Number.parseInt(value.trim(), 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}
