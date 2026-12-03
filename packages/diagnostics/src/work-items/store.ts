import type {
  ExternalFindingWorkItemSnapshot,
  FindingHandoff,
  FindingWorkItem,
  FindingWorkItemProvider,
} from './types.js';

export interface CreateFindingHandoffInput {
  id: string;
  findingId: string;
  provider: FindingWorkItemProvider;
  destination: Record<string, string>;
  replacesWorkItemId: string | null;
  createdAt: number;
}

export interface CompleteFindingHandoffInput {
  workItemId: string;
  snapshot: ExternalFindingWorkItemSnapshot;
  claimToken: string;
  completedAt: number;
}

export interface UpdateFindingWorkItemSnapshotInput {
  snapshot: ExternalFindingWorkItemSnapshot;
  syncedAt: number;
}

export interface FindingWorkItemStore {
  createHandoff(
    projectId: string,
    input: CreateFindingHandoffInput,
  ): Promise<{ handoff: FindingHandoff; created: boolean }>;
  getHandoff(projectId: string, handoffId: string): Promise<FindingHandoff | null>;
  getCurrentHandoffForFinding(projectId: string, findingId: string): Promise<FindingHandoff | null>;
  listCurrentHandoffsForFindingIds(
    projectId: string,
    findingIds: readonly string[],
  ): Promise<FindingHandoff[]>;
  claimHandoff(
    projectId: string,
    handoffId: string,
    input: { claimToken: string; claimedAt: number; claimExpiresAt: number },
  ): Promise<FindingHandoff | null>;
  completeHandoff(
    projectId: string,
    handoffId: string,
    input: CompleteFindingHandoffInput,
  ): Promise<FindingWorkItem | null>;
  failHandoff(
    projectId: string,
    handoffId: string,
    input: { claimToken: string; message: string; failedAt: number },
  ): Promise<FindingHandoff | null>;
  abandonHandoff(
    projectId: string,
    handoffId: string,
    input: { abandonedAt: number },
  ): Promise<FindingHandoff | null>;

  get(projectId: string, workItemId: string): Promise<FindingWorkItem | null>;
  getPrimaryForFinding(projectId: string, findingId: string): Promise<FindingWorkItem | null>;
  listPrimaryForFindingIds(
    projectId: string,
    findingIds: readonly string[],
  ): Promise<FindingWorkItem[]>;
  listForFinding(projectId: string, findingId: string): Promise<FindingWorkItem[]>;
  listSyncable(projectId: string, options?: { limit?: number }): Promise<FindingWorkItem[]>;
  updateSnapshot(
    projectId: string,
    workItemId: string,
    input: UpdateFindingWorkItemSnapshotInput,
  ): Promise<FindingWorkItem | null>;
  markSyncError(
    projectId: string,
    workItemId: string,
    input: { message: string; failedAt: number },
  ): Promise<FindingWorkItem | null>;
}
