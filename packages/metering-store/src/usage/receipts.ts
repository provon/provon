import { USAGE_METERS } from './meters.js';
import { hashMeteredUsageFactId } from './fact-id.js';
import { prepareUsageAggregates, positiveSafeInteger } from './aggregates.js';
import type { CommitUsageFactsInput, MeteredUsageFactInput } from './ledger.js';

/** Maximum age for incrementally accepting a fact, measured from its immutable occurrence time. */
export const DEFAULT_USAGE_REPLAY_WINDOW_MS = 90 * 24 * 60 * 60 * 1000;
const MAX_USAGE_CLOCK_SKEW_MS = 5 * 60 * 1000;

export interface UsageLedgerOptions {
  readonly now?: () => number;
  /** Admission window may be shortened; receipts always retain the full 90-day identity horizon. */
  readonly replayWindowMs?: number;
}

export interface PreparedUsageReceipt {
  readonly id: string;
  readonly organizationId: string;
  readonly occurredAt: number;
  readonly expiresAt: number;
  readonly replayDeadline: number;
  readonly createdAt: number;
  readonly payload: MeteredUsageFactInput;
}

/** Validate the entire commit, including duplicates, before either persistence adapter writes. */
export function prepareUsageReceipts(
  input: CommitUsageFactsInput,
  now: number,
  replayWindowMs: number,
): PreparedUsageReceipt[] {
  positiveSafeInteger(replayWindowMs, 'Usage replay window');
  if (replayWindowMs > DEFAULT_USAGE_REPLAY_WINDOW_MS) {
    throw new Error('Usage replay window cannot exceed 90 days');
  }
  if (input.facts.length === 0) return [];
  prepareUsageAggregates(input.facts, now, input.periodStart);
  const receipts = new Map<string, PreparedUsageReceipt>();
  for (const fact of input.facts) {
    if (!USAGE_METERS.includes(fact.meter)) {
      throw new Error(`Unknown usage fact meter: ${String(fact.meter)}`);
    }
    if (!fact.organizationId || !fact.projectId || !fact.meteredObjectId) {
      throw new Error('Usage facts require organization, project and metered object identities');
    }
    if (fact.occurredAt > now + MAX_USAGE_CLOCK_SKEW_MS) {
      throw new Error('Usage fact occurrence time is too far in the future');
    }
    const id = hashMeteredUsageFactId(fact);
    const existing = receipts.get(id);
    if (existing) {
      // Field order in callers' objects must not affect duplicate validation.
      if (factContent(existing.payload) !== factContent(fact)) {
        throw new Error(`Conflicting usage facts in one commit: ${id}`);
      }
      continue;
    }
    const expiresAt = fact.occurredAt + DEFAULT_USAGE_REPLAY_WINDOW_MS;
    if (!Number.isSafeInteger(expiresAt))
      throw new Error('Usage replay deadline exceeds safe integers');
    receipts.set(id, {
      id,
      organizationId: fact.organizationId,
      occurredAt: fact.occurredAt,
      expiresAt,
      replayDeadline: fact.occurredAt + replayWindowMs,
      createdAt: now,
      payload: fact,
    });
  }
  return [...receipts.values()];
}

export function assertUsageReplayDeadline(
  receipts: readonly PreparedUsageReceipt[],
  now: number,
): void {
  const expired = receipts.find((receipt) => receipt.replayDeadline <= now);
  if (expired) throw new UsageReplayExpiredError(expired.id);
}

/** Terminal incremental-ingest rejection; old facts require an explicit aggregate rebuild. */
export class UsageReplayExpiredError extends Error {
  constructor(readonly factId: string) {
    super(`Usage fact ${factId} is outside the replay window; use the usage aggregate rebuild`);
    this.name = 'UsageReplayExpiredError';
  }
}

function factContent(fact: MeteredUsageFactInput): string {
  return JSON.stringify([
    fact.organizationId,
    fact.projectId,
    fact.meter,
    fact.meteredObjectId,
    fact.usageUnits,
    fact.occurredAt,
    ...(fact.meter === 'model_tokens'
      ? [
          fact.requestedModel,
          fact.resolvedModel,
          fact.tokenUsage.input,
          fact.tokenUsage.cacheRead,
          fact.tokenUsage.cacheWrite,
          fact.tokenUsage.output,
          fact.tokenUsage.reasoning,
        ]
      : []),
  ]);
}
