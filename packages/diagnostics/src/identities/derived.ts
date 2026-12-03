/**
 * Deterministic derived identity primitive for the diagnostics domain.
 *
 * This internal mixing module is not re-exported through the public barrel.
 * Prefix scope and part order are owned by nearby responsibility modules; this
 * file performs only the mixing and has no business semantics of its own.
 *
 * The body is a fixed-width 13-character base36 FNV-1a 64 digest from the
 * `fnv1a-64` package. The part list is JSON-encoded before hashing, which keeps
 * part boundaries unforgeable (['ab'] differs from ['a','b']) and is
 * deterministic for the same input, so equal prefix and parts always produce
 * the same id.
 */
import { fnv1a64BigInt } from 'fnv1a-64';

/** Build a deterministic derived identity from the supplied prefix and ordered parts. */
export function hashDiagnosticsId(prefix: string, parts: readonly string[]): string {
  const digest = fnv1a64BigInt(JSON.stringify(parts)).toString(36).padStart(13, '0');
  return `${prefix}${digest}`;
}
