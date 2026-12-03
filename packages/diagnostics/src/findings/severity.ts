import type { FindingSeverity } from './types.js';

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

export function severityFromConcern(concern: number): FindingSeverity {
  const c = clamp01(concern);
  if (c >= 0.5) return 'critical';
  if (c >= 0.2) return 'high';
  if (c >= 0.05) return 'medium';
  if (c > 0) return 'low';
  return 'info';
}

/**
 * Single severity ordering used everywhere findings or signals are ranked.
 * Higher sorts first. Ranks are contiguous integers so callers can use them
 * for ordering; for a normalized [0,1] weight divide by the max rank.
 */
export const SEVERITY_RANKS: Readonly<Record<FindingSeverity, number>> = {
  critical: 5,
  high: 4,
  medium: 3,
  low: 2,
  info: 1,
};

export function severityRank(severity: FindingSeverity): number {
  return SEVERITY_RANKS[severity] ?? 0;
}
