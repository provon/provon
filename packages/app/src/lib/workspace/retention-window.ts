import { writable } from 'svelte/store';

/**
 * Neutral upper bound (in milliseconds) on the history windows a user can pick
 * in time-range controls.
 *
 * `null` means no upper bound: the community workbench keeps every window
 * selectable. A host that provisions a per-organization retention horizon can
 * call {@link setRetentionWindowLimitMs} after loading its session data; the
 * store carries no plan, subscription, or commercial identity of its own.
 */
const retentionLimitMs = writable<number | null>(null);

/** Readable limit bound; `null` (default) means unlimited. */
export const retentionWindowLimitMs = retentionLimitMs;

export function setRetentionWindowLimitMs(limitMs: number | null): void {
  retentionLimitMs.set(limitMs);
}

/** Convenience setter when the horizon is delivered in whole calendar days. */
export function setRetentionWindowLimitDays(days: number | null): void {
  retentionLimitMs.set(
    days == null || !Number.isFinite(days) || days <= 0 ? null : Math.round(days) * 86_400_000,
  );
}
