import { beforeEach, describe, expect, it, vi } from 'vitest';
import { handleMaintenance } from './handler.js';

const mocks = vi.hoisted(() => ({
  getMaintenanceRuntime: vi.fn(),
  runMetaStoreMaintenanceScheduledTick: vi.fn(async () => undefined),
  runUsageReceiptPruneScheduledTick: vi.fn(async () => ({ deleted: 0 })),
  runUsageRecoveryScheduledTick: vi.fn(async () => ({ delivered: 0 })),
  runFindingWorkItemSyncScheduledTick: vi.fn(async () => undefined),
}));

vi.mock('./composition.js', () => ({
  getMaintenanceRuntime: mocks.getMaintenanceRuntime,
}));
vi.mock('./jobs.js', () => ({
  runMetaStoreMaintenanceScheduledTick: mocks.runMetaStoreMaintenanceScheduledTick,
  runUsageReceiptPruneScheduledTick: mocks.runUsageReceiptPruneScheduledTick,
  runUsageRecoveryScheduledTick: mocks.runUsageRecoveryScheduledTick,
  runFindingWorkItemSyncScheduledTick: mocks.runFindingWorkItemSyncScheduledTick,
}));

describe('handleMaintenance', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getMaintenanceRuntime.mockResolvedValue({
      runDataRetentionOnce: vi.fn(async () => undefined),
    });
    mocks.runFindingWorkItemSyncScheduledTick.mockResolvedValue(undefined);
  });

  it('runs neutral retention, store maintenance and work-item synchronization', async () => {
    await handleMaintenance({ cron: '0 */6 * * *' } as ScheduledController, {} as never);

    expect(mocks.runMetaStoreMaintenanceScheduledTick).toHaveBeenCalledOnce();
    expect(mocks.runUsageReceiptPruneScheduledTick).toHaveBeenCalledOnce();
    expect(mocks.runUsageRecoveryScheduledTick).toHaveBeenCalledOnce();
    expect(mocks.runFindingWorkItemSyncScheduledTick).toHaveBeenCalledOnce();
  });

  it('continues pruning and healthy tasks when usage warehouse recovery fails', async () => {
    mocks.runUsageRecoveryScheduledTick.mockRejectedValueOnce(new Error('warehouse unavailable'));
    await expect(handleMaintenance({} as ScheduledController, {} as never)).rejects.toThrow(
      'usage-recovery',
    );
    expect(mocks.runUsageReceiptPruneScheduledTick).toHaveBeenCalledOnce();
    expect(mocks.runFindingWorkItemSyncScheduledTick).toHaveBeenCalledOnce();
  });

  it('aggregates per-project sync failures into the scheduler aggregate error without aborting healthy tasks', async () => {
    mocks.runFindingWorkItemSyncScheduledTick.mockResolvedValue({
      failures: [
        { projectId: 'project_bad', error: new Error('sync boom') },
        { projectId: 'project_other', error: new Error('sync again') },
      ],
    });

    await expect(
      handleMaintenance({ cron: '0 */6 * * *' } as ScheduledController, {} as never),
    ).rejects.toMatchObject({
      name: 'AggregateError',
      errors: expect.arrayContaining([
        expect.objectContaining({ message: 'sync boom' }),
        expect.objectContaining({ message: 'sync again' }),
      ]),
    });

    expect(mocks.runMetaStoreMaintenanceScheduledTick).toHaveBeenCalledOnce();
    expect(mocks.runFindingWorkItemSyncScheduledTick).toHaveBeenCalledOnce();
  });

  it('resolves when the sync tick reports zero per-project failures', async () => {
    mocks.runFindingWorkItemSyncScheduledTick.mockResolvedValue({ failures: [] });

    await expect(
      handleMaintenance({ cron: '0 */6 * * *' } as ScheduledController, {} as never),
    ).resolves.toBeUndefined();
  });
});
