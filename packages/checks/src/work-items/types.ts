export const FINDING_WORK_ITEM_PROVIDERS = ['github', 'gitlab', 'linear', 'jira'] as const;
export type FindingWorkItemProvider = (typeof FINDING_WORK_ITEM_PROVIDERS)[number];

export const FINDING_HANDOFF_STATUSES = ['pending', 'failed', 'completed'] as const;
export type FindingHandoffStatus = (typeof FINDING_HANDOFF_STATUSES)[number];

/** A request to create or replace an external work item for a Finding. */
export interface FindingHandoff {
  id: string;
  findingId: string;
  provider: FindingWorkItemProvider;
  destination: Record<string, string>;
  status: FindingHandoffStatus;
  workItemId: string | null;
  replacesWorkItemId: string | null;
  lastError: string | null;
  claimToken: string | null;
  claimExpiresAt: number | null;
  isCurrent: boolean;
  createdAt: number;
  updatedAt: number;
}

export const FINDING_WORK_ITEM_STATUSES = ['todo', 'doing', 'done', 'canceled', 'unknown'] as const;
export type FindingWorkItemStatus = (typeof FINDING_WORK_ITEM_STATUSES)[number];
export type FindingWorkItemSyncStatus = 'synced' | 'error';

/** A provider work item that is known to exist and has a stable external identity. */
export interface FindingWorkItem {
  id: string;
  handoffId: string;
  findingId: string;
  provider: FindingWorkItemProvider;
  destination: Record<string, string>;
  externalId: string;
  externalKey: string;
  url: string;
  status: FindingWorkItemStatus;
  nativeStatusId: string | null;
  nativeStatusName: string | null;
  syncStatus: FindingWorkItemSyncStatus;
  remoteUpdatedAt: number | null;
  lastSyncedAt: number;
  lastError: string | null;
  isPrimary: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface ExternalFindingWorkItemSnapshot {
  destination: Record<string, string>;
  externalId: string;
  externalKey: string;
  url: string;
  status: FindingWorkItemStatus;
  nativeStatusId: string | null;
  nativeStatusName: string | null;
  remoteUpdatedAt: number | null;
  verification: 'verified' | 'unverified';
}

export interface FindingHandoffRequest {
  handoffId: string;
  destination: Record<string, string>;
  title: string;
  body: string;
  labels: readonly string[];
}

/** Provider-neutral adapter implemented by API-side issue tracker clients. */
export interface FindingWorkItemAdapter {
  readonly provider: FindingWorkItemProvider;
  findExisting(
    projectId: string,
    request: FindingHandoffRequest,
  ): Promise<ExternalFindingWorkItemSnapshot | null>;
  create(
    projectId: string,
    request: FindingHandoffRequest,
  ): Promise<ExternalFindingWorkItemSnapshot>;
  fetch(
    projectId: string,
    workItem: FindingWorkItem,
  ): Promise<ExternalFindingWorkItemSnapshot | null>;
}
