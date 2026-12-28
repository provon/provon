import type { CheckRunTask } from './tasks.js';

/** Execution outcome passed to trace and neutral usage recorders. */
export interface CheckRunRecord {
  job: CheckRunTask;
  attempt: number;
  startedAt: number;
  finishedAt: number;
  status: 'completed' | 'skipped' | 'failed';
  traceIds: readonly string[];
  skipReason?: string | null;
  errorMessage?: string | null;
  resultCount?: number;
  attributes?: Record<string, string | number | boolean>;
  analysisPerformed: boolean;
}

export interface CheckRunRecorder {
  record(input: CheckRunRecord): Promise<void>;
}
