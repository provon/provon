export function normalizeRequiredText(value: unknown, fieldName: string): string {
  if (typeof value !== 'string') throw new Error(`${fieldName} is required`);
  const trimmed = value.trim();
  if (!trimmed) throw new Error(`${fieldName} is required`);
  return trimmed;
}
