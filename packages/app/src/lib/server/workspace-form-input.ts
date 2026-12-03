export function normalizeOptionalString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim();
  return normalized || null;
}

export function normalizeRequiredString(value: unknown): string {
  const normalized = normalizeOptionalString(value);
  if (normalized === null) throw new Error('Required string value is missing or blank');
  return normalized;
}
