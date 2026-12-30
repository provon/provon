import { beforeEach, describe, expect, it, vi } from 'vitest';
import { handleMaintenance } from './handler.js';

const mocks = vi.hoisted(() => ({
  getMaintenanceRuntime: vi.fn(),
  runMetaStoreMaintenanceScheduledTick: vi.fn(async () => undefined),
  runUsageReceiptPruneScheduledTick: vi.fn(async () => ({ deleted: 0 })),
  runUsageRecoveryScheduledTick: vi.fn(async () => ({ delivered: 0 })),
}));

vi.mock('./composition.js', () => ({
  getMaintenanceRuntime: mocks.getMaintenanceRuntime,
}));
vi.mock('./jobs.js', () => ({
  runMetaStoreMaintenanceScheduledTick: mocks.runMetaStoreMaintenanceScheduledTick,
  runUsageReceiptPruneScheduledTick: mocks.runUsageReceiptPruneScheduledTick,
  runUsageRecoveryScheduledTick: mocks.runUsageRecoveryScheduledTick,
}));

describe('handleMaintenance', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getMaintenanceRuntime.mockResolvedValue({
      runDataRetentionOnce: vi.fn(async () => undefined),
    });
  });

  it('runs neutral retention, store maintenance and usage tasks', async () => {
    await handleMaintenance({ cron: '0 */6 * * *' } as ScheduledController, {} as never);

    expect(mocks.runMetaStoreMaintenanceScheduledTick).toHaveBeenCalledOnce();
    expect(mocks.runUsageReceiptPruneScheduledTick).toHaveBeenCalledOnce();
    expect(mocks.runUsageRecoveryScheduledTick).toHaveBeenCalledOnce();
  });

  it('continues pruning and healthy tasks when usage warehouse recovery fails', async () => {
    mocks.runUsageRecoveryScheduledTick.mockRejectedValueOnce(new Error('warehouse unavailable'));
    await expect(handleMaintenance({} as ScheduledController, {} as never)).rejects.toThrow(
      'usage-recovery',
    );
    expect(mocks.runUsageReceiptPruneScheduledTick).toHaveBeenCalledOnce();
  });
});
