import { describe, expect, it } from 'vitest';
import { runUsageReceiptPruneScheduledTick, runUsageRecoveryScheduledTick } from './jobs.js';

describe('runUsageReceiptPruneScheduledTick', () => {
  it('is an empty no-op when the metering D1 binding is absent', async () => {
    // The job only deletes expired, acknowledged receipts; with no metering binding
    // it must short-circuit to zero rather than constructing a ledger.
    await expect(
      runUsageReceiptPruneScheduledTick(
        {} as unknown as Parameters<typeof runUsageReceiptPruneScheduledTick>[0],
      ),
    ).resolves.toEqual({ deleted: 0 });
  });
});

it('skips receipt recovery when the metering binding is absent', async () => {
  await expect(runUsageRecoveryScheduledTick({} as never)).resolves.toEqual({ delivered: 0 });
});
