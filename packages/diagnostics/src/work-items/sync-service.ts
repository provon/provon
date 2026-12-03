import type {
  ExternalFindingWorkItemSnapshot,
  FindingWorkItem,
  FindingWorkItemAdapter,
} from './types.js';
import type { FindingWorkItemStore } from './store.js';
import type { Finding } from '../findings/finding.js';
import type { FindingStore } from '../findings/store.js';
import type { FindingResolutionStatus } from '../findings/types.js';

export interface FindingWorkItemSyncResult {
  checked: number;
  updated: number;
  failed: number;
}

export type FindingWorkItemSyncOutcome =
  | 'updated'
  | 'unchanged'
  | 'failed'
  | 'not_syncable'
  | 'not_current';

export class FindingWorkItemSyncService {
  constructor(
    private readonly findingStore: FindingStore,
    private readonly workItemStore: FindingWorkItemStore,
    private readonly providerAdapters: readonly FindingWorkItemAdapter[],
    private readonly clock: () => number = Date.now,
  ) {}

  async sync(
    projectId: string,
    options: { limit?: number } = {},
  ): Promise<FindingWorkItemSyncResult> {
    const workItems = await this.workItemStore.listSyncable(projectId, {
      limit: options.limit ?? 500,
    });
    const result: FindingWorkItemSyncResult = { checked: 0, updated: 0, failed: 0 };
    for (const workItem of workItems) {
      result.checked += 1;
      const updated = await this.syncWorkItem(projectId, workItem);
      if (updated === 'updated') result.updated += 1;
      if (updated === 'failed') result.failed += 1;
    }
    return result;
  }

  async syncOne(projectId: string, workItemId: string): Promise<FindingWorkItemSyncOutcome> {
    const workItem = await this.workItemStore.get(projectId, workItemId);
    if (!workItem || !workItem.externalId) return 'not_syncable';
    if (!workItem.isPrimary) return 'not_current';
    return this.syncWorkItem(projectId, workItem);
  }

  private async syncWorkItem(
    projectId: string,
    workItem: FindingWorkItem,
  ): Promise<FindingWorkItemSyncOutcome> {
    const current = await this.workItemStore.getPrimaryForFinding(projectId, workItem.findingId);
    if (!workItem.isPrimary || current?.id !== workItem.id) return 'not_current';
    const adapter = this.providerAdapters.find(
      (candidate) => candidate.provider === workItem.provider,
    );
    if (!adapter) {
      await this.markFailure(projectId, workItem, `${workItem.provider} adapter is unavailable`);
      return 'failed';
    }
    try {
      const snapshot = await adapter.fetch(projectId, workItem);
      if (!snapshot) {
        await this.markFailure(projectId, workItem, 'External work item was not found');
        return 'failed';
      }
      const now = this.clock();
      const changed = snapshotChanged(workItem, snapshot);
      const updated = await this.workItemStore.updateSnapshot(projectId, workItem.id, {
        snapshot,
        syncedAt: now,
      });
      if (!updated) return 'not_current';
      const stillCurrent = await this.workItemStore.getPrimaryForFinding(
        projectId,
        workItem.findingId,
      );
      if (stillCurrent?.id !== workItem.id) return 'not_current';
      const finding = await this.findingStore.getFinding(projectId, workItem.findingId);
      if (finding && finding.reviewStatus !== 'dismissed') {
        await this.projectFindingResolution(projectId, finding, snapshot, now);
      }
      return changed ? 'updated' : 'unchanged';
    } catch (error) {
      await this.markFailure(projectId, workItem, errorMessage(error));
      return 'failed';
    }
  }

  private async projectFindingResolution(
    projectId: string,
    finding: Finding,
    snapshot: ExternalFindingWorkItemSnapshot,
    now: number,
  ): Promise<void> {
    // A dismissed finding must not have its resolution status projected from a
    // remote work item; the dismissal is a deliberate human decision.
    if (finding.reviewStatus === 'dismissed') return;
    const resolutionStatus = projectedResolutionStatus(
      finding.resolutionStatus ?? 'unresolved',
      snapshot,
    );
    const resolvedAt = resolutionStatus === 'resolved' ? (finding.resolvedAt ?? now) : null;
    if (resolutionStatus === finding.resolutionStatus && resolvedAt === finding.resolvedAt) {
      return;
    }
    await this.findingStore.updateFinding(projectId, finding.id, {
      resolutionStatus,
      resolvedAt,
      ...(resolutionStatus === 'regressed' ? { regressedAt: now } : {}),
    });
  }

  private async markFailure(
    projectId: string,
    workItem: FindingWorkItem,
    message: string,
  ): Promise<void> {
    await this.workItemStore.markSyncError(projectId, workItem.id, {
      message,
      failedAt: this.clock(),
    });
  }
}

export function projectedResolutionStatus(
  current: FindingResolutionStatus,
  snapshot: Pick<ExternalFindingWorkItemSnapshot, 'status' | 'verification'>,
): FindingResolutionStatus {
  if (snapshot.status === 'done') {
    if (snapshot.verification === 'verified') return 'resolved';
    if (current === 'resolved' || current === 'regressed') return current;
    return 'awaiting_verification';
  }
  if (snapshot.status === 'todo' || snapshot.status === 'doing') {
    return current === 'resolved' || current === 'awaiting_verification' ? 'regressed' : current;
  }
  if (snapshot.status === 'canceled') return 'unresolved';
  return current;
}

function snapshotChanged(
  workItem: FindingWorkItem,
  snapshot: ExternalFindingWorkItemSnapshot,
): boolean {
  return (
    workItem.status !== snapshot.status ||
    workItem.nativeStatusId !== snapshot.nativeStatusId ||
    workItem.nativeStatusName !== snapshot.nativeStatusName ||
    workItem.remoteUpdatedAt !== snapshot.remoteUpdatedAt ||
    workItem.url !== snapshot.url
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
