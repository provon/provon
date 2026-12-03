/** Progress of a user-requested sweep over past conversations, not execution history. */
export type DiagnosticBackfillStatus = 'queued' | 'running' | 'completed' | 'failed';

export interface DiagnosticBackfillRecord {
  id: string;
  projectId: string;
  ruleId: string;
  startMs: number;
  endMs: number;
  maxConversations: number;
  status: DiagnosticBackfillStatus;
  scannedConversations: number;
  runsCreated: number;
  page: number;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  errorMessage: string | null;
}

export interface UpsertDiagnosticBackfillInput {
  id: string;
  ruleId: string;
  startMs: number;
  endMs: number;
  maxConversations: number;
  createdAt: number;
}

export interface DiagnosticBackfillProgress {
  scannedConversations: number;
  runsCreated: number;
  page: number;
}

export interface ListDiagnosticBackfillsOptions {
  ruleId?: string;
  limit?: number;
}

export interface DiagnosticBackfillStore {
  upsertBackfill(
    projectId: string,
    input: UpsertDiagnosticBackfillInput,
  ): Promise<DiagnosticBackfillRecord>;
  advanceBackfill(
    projectId: string,
    backfillId: string,
    progress: DiagnosticBackfillProgress,
  ): Promise<DiagnosticBackfillRecord | null>;
  completeBackfill(
    projectId: string,
    backfillId: string,
    progress: DiagnosticBackfillProgress,
    finishedAt: number,
  ): Promise<DiagnosticBackfillRecord | null>;
  failBackfill(
    projectId: string,
    backfillId: string,
    errorMessage: string,
    finishedAt: number,
  ): Promise<DiagnosticBackfillRecord | null>;
  listBackfills(
    projectId: string,
    options?: ListDiagnosticBackfillsOptions,
  ): Promise<DiagnosticBackfillRecord[]>;
}
