/**
 * Small structural helpers used by every ATD collection adapter.
 *
 * Used by the trajectory projection (`trajectory-projection.ts`), the case
 * loader (`case-loader.ts`) and their tests: record guards, string coercion and
 * participant-id normalisation. These are generic utilities with no detector
 * logic and no vocabulary.
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function firstString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

export function stringifyValue(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/** Normalise a participant name to a stable lowercase id (non-alphanumerics -> '-'). */
export function stableId(value: string): string {
  return (
    value
      .trim()
      .toLocaleLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'unknown'
  );
}

/** Whether a participant is one of the generic built-in roles rather than a named agent. */
export function isGenericParticipant(participant: string): boolean {
  return ['system', 'user', 'runtime', 'assistant'].includes(stableId(participant));
}
