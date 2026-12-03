/**
 * Generated identity primitive for the diagnostics domain.
 *
 * Used for objects that must be brand-new on every creation: handoff records,
 * external work items, claim tokens, and backfill request keys. Deterministic
 * derived identities belong in `derived.ts`; the two kinds must not be mixed.
 *
 * The body is a hyphen-free UUIDv7 hex string rendered by the `uuid` package.
 * Callers pass a fixed four-letter prefix, which is used as-is. Production
 * callers omit the options; tests pass uuid `Version7Options` (`msecs` +
 * `random`) to reproduce a body without touching internal state.
 */
import { v7, type Version7Options } from 'uuid';

/** Build a fresh identity: the supplied prefix plus a 32-character hyphen-free v7 hex body. */
export function createDiagnosticsId(prefix: string, options?: Version7Options): string {
  return `${prefix}${v7(options).replace(/-/g, '')}`;
}
