import type { DiagnosticRunTask } from './tasks.js';

/** Execution outcome passed to trace and neutral usage recorders. */
export interface DiagnosticRunRecord {
  job: DiagnosticRunTask;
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

export interface DiagnosticRunRecorder {
  record(input: DiagnosticRunRecord): Promise<void>;
}
