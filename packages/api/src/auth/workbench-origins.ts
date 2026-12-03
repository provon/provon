export function parseWorkbenchOrigins(value: string | undefined): string[] {
  const origins = new Set<string>();

  for (const candidate of value?.split(',') ?? []) {
    try {
      const url = new URL(candidate.trim());
      if (url.protocol === 'http:' || url.protocol === 'https:') {
        origins.add(url.origin);
      }
    } catch {
      // Ignore malformed configuration entries while preserving valid origins.
    }
  }

  return [...origins];
}
