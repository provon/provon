import { createHash } from 'node:crypto';

/**
 * W3C-shaped identifiers derived from stable session facts. Digesting makes a
 * replayed event map to the same span instead of creating a duplicate trace.
 */
export function traceIdFor(parts: readonly string[]): string {
  return hexId(parts, 32);
}

export function spanIdFor(parts: readonly string[]): string {
  return hexId(parts, 16);
}

function hexId(parts: readonly string[], length: number): string {
  const digest = createHash('sha256').update(parts.join('\u0000')).digest('hex').slice(0, length);
  // W3C forbids an all-zero identifier.
  return /^0+$/.test(digest) ? `${'0'.repeat(length - 1)}1` : digest;
}
