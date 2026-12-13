import { beforeEach, describe, expect, it, vi } from 'vitest';
import { handleMaintenance } from './handler.js';

const mocks = vi.hoisted(() => ({
  getMaintenanceRuntime: vi.fn(),
  runMetaStoreMaintenanceScheduledTick: vi.fn(async () => undefined),
  runUsageReceiptPruneScheduledTick: vi.fn(async () => ({ deleted: 0 })),
  runUsageRecoveryScheduledTick: vi.fn(async () => ({ delivered: 0 })),
  runFindingWorkItemSyncScheduledTick: vi.fn(async () => undefined),
  runWebhookDeliveryScheduledTick: vi.fn(async () => ({ processed: 0 })),
}));

vi.mock('./composition.js', () => ({
  getMaintenanceRuntime: mocks.getMaintenanceRuntime,
}));
vi.mock('./jobs.js', () => ({
  runMetaStoreMaintenanceScheduledTick: mocks.runMetaStoreMaintenanceScheduledTick,
  runUsageReceiptPruneScheduledTick: mocks.runUsageReceiptPruneScheduledTick,
  runUsageRecoveryScheduledTick: mocks.runUsageRecoveryScheduledTick,
  runFindingWorkItemSyncScheduledTick: mocks.runFindingWorkItemSyncScheduledTick,
  runWebhookDeliveryScheduledTick: mocks.runWebhookDeliveryScheduledTick,
  WEBHOOK_DELIVERY_CRON: '*/1 * * * *',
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

  it('runs only webhook delivery for the per-minute webhook cron', async () => {
    await handleMaintenance({ cron: '*/1 * * * *' } as ScheduledController, {} as never);

    expect(mocks.runWebhookDeliveryScheduledTick).toHaveBeenCalledOnce();
    expect(mocks.runMetaStoreMaintenanceScheduledTick).not.toHaveBeenCalled();
    expect(mocks.runUsageRecoveryScheduledTick).not.toHaveBeenCalled();
    expect(mocks.runFindingWorkItemSyncScheduledTick).not.toHaveBeenCalled();
  });

  it('includes webhook delivery as a safety net on the full six-hour cron', async () => {
    await handleMaintenance({ cron: '0 */6 * * *' } as ScheduledController, {} as never);

    expect(mocks.runWebhookDeliveryScheduledTick).toHaveBeenCalledOnce();
  });

  it('surfaces webhook delivery failures on the per-minute cron', async () => {
    mocks.runWebhookDeliveryScheduledTick.mockRejectedValueOnce(new Error('d1 unavailable'));

    await expect(
      handleMaintenance({ cron: '*/1 * * * *' } as ScheduledController, {} as never),
    ).rejects.toMatchObject({ name: 'AggregateError' });
  });
});
