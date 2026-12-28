/** Progress of a user-requested sweep over past conversations, not execution history. */
export type CheckBackfillStatus = 'queued' | 'running' | 'completed' | 'failed';

export interface CheckBackfillRecord {
  id: string;
  projectId: string;
  ruleId: string;
  startMs: number;
  endMs: number;
  maxConversations: number;
  status: CheckBackfillStatus;
  scannedConversations: number;
  runsCreated: number;
  page: number;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  errorMessage: string | null;
}

export interface UpsertCheckBackfillInput {
  id: string;
  ruleId: string;
  startMs: number;
  endMs: number;
  maxConversations: number;
  createdAt: number;
}

export interface CheckBackfillProgress {
  scannedConversations: number;
  runsCreated: number;
  page: number;
}

export interface ListCheckBackfillsOptions {
  ruleId?: string;
  limit?: number;
}

export interface CheckBackfillStore {
  upsertBackfill(projectId: string, input: UpsertCheckBackfillInput): Promise<CheckBackfillRecord>;
  advanceBackfill(
    projectId: string,
    backfillId: string,
    progress: CheckBackfillProgress,
  ): Promise<CheckBackfillRecord | null>;
  completeBackfill(
    projectId: string,
    backfillId: string,
    progress: CheckBackfillProgress,
    finishedAt: number,
  ): Promise<CheckBackfillRecord | null>;
  failBackfill(
    projectId: string,
    backfillId: string,
    errorMessage: string,
    finishedAt: number,
  ): Promise<CheckBackfillRecord | null>;
  listBackfills(
    projectId: string,
    options?: ListCheckBackfillsOptions,
  ): Promise<CheckBackfillRecord[]>;
}
