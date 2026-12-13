import { describe, expect, it, vi } from 'vitest';
import type { FindingWorkItemSyncResult } from '@provon/diagnostics/work-items';
import type { MaintenanceRuntime } from './composition.js';
import {
  runFindingWorkItemSyncScheduledTick,
  runUsageReceiptPruneScheduledTick,
  runUsageRecoveryScheduledTick,
  runWebhookDeliveryScheduledTick,
  WEBHOOK_DELIVERY_BATCH,
} from './jobs.js';

function syncResult(partial: Partial<FindingWorkItemSyncResult> = {}): FindingWorkItemSyncResult {
  return { checked: 0, updated: 0, failed: 0, ...partial };
}

function fakeRuntime(
  projects: { id: string }[],
  sync: (projectId: string) => Promise<unknown>,
): MaintenanceRuntime {
  return {
    extraScheduledTasks: [],
    runDataRetentionOnce: vi.fn(),
    workspaceStore: { listProjects: vi.fn(async () => projects) },
    findingWorkItemSyncService: { sync: vi.fn(sync) },
  } as unknown as MaintenanceRuntime;
}

describe('runFindingWorkItemSyncScheduledTick', () => {
  it('returns an empty failure list when syncer or workspace store is absent', async () => {
    await expect(
      runFindingWorkItemSyncScheduledTick({
        extraScheduledTasks: [],
        runDataRetentionOnce: vi.fn(),
      } as unknown as MaintenanceRuntime),
    ).resolves.toEqual({ failures: [] });
  });

  it('continues healthy projects and collects one failure entry per thrown project error', async () => {
    const sync = vi.fn(async (projectId: string) => {
      if (projectId === 'project_bad') throw new Error('sync boom');
      return syncResult({ checked: 1, updated: 1, failed: 0 });
    });
    const runtime = fakeRuntime([{ id: 'project_bad' }, { id: 'project_good' }], sync);

    await expect(runFindingWorkItemSyncScheduledTick(runtime)).resolves.toMatchObject({
      failures: [{ projectId: 'project_bad', error: expect.any(Error) }],
    });
    expect(sync).toHaveBeenCalledTimes(2);
    expect(sync).toHaveBeenCalledWith('project_bad', { limit: 25 });
    expect(sync).toHaveBeenCalledWith('project_good', { limit: 25 });
  });

  it('reports no failures when every project synchronizes with zero failed work items', async () => {
    const runtime = fakeRuntime(
      [{ id: 'p1' }, { id: 'p2' }],
      vi.fn(async () => syncResult({ checked: 2, updated: 2, failed: 0 })),
    );

    await expect(runFindingWorkItemSyncScheduledTick(runtime)).resolves.toEqual({
      failures: [],
    });
  });

  it('surfaces resolved non-exception failed work-item counts without re-running healthy projects', async () => {
    const sync = vi.fn(async (projectId: string) => {
      if (projectId === 'project_bad') {
        return syncResult({ checked: 3, updated: 1, failed: 2 });
      }
      return syncResult({ checked: 1, updated: 1, failed: 0 });
    });
    const runtime = fakeRuntime([{ id: 'project_bad' }, { id: 'project_good' }], sync);

    await expect(runFindingWorkItemSyncScheduledTick(runtime)).resolves.toMatchObject({
      failures: [
        {
          projectId: 'project_bad',
          result: { checked: 3, updated: 1, failed: 2 },
          error: expect.objectContaining({
            message: expect.stringContaining('2 failed of 3 checked'),
          }),
        },
      ],
    });
    expect(sync).toHaveBeenCalledTimes(2);
    expect(sync).toHaveBeenCalledWith('project_good', { limit: 25 });
  });
});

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

describe('runWebhookDeliveryScheduledTick', () => {
  it('is a no-op when the webhook service is absent', async () => {
    await expect(
      runWebhookDeliveryScheduledTick({} as unknown as MaintenanceRuntime),
    ).resolves.toEqual({ processed: 0 });
  });

  it('drains due deliveries with the worker batch cap', async () => {
    const processDue = vi.fn(async () => ({ processed: 3 }));
    const runtime = { webhookDelivery: { processDue } } as unknown as MaintenanceRuntime;

    await expect(runWebhookDeliveryScheduledTick(runtime)).resolves.toEqual({ processed: 3 });
    expect(processDue).toHaveBeenCalledWith(WEBHOOK_DELIVERY_BATCH);
    expect(WEBHOOK_DELIVERY_BATCH).toBeGreaterThan(0);
  });
});
