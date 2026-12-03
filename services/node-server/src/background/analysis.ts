import {
  executeDiagnosticTask,
  shouldRetryDiagnosticTaskError,
} from '@provon/api/diagnostics/task-handler';
import type { LibsqlDiagnosticsQueue } from '../platform/libsql/queues/diagnostics.js';
import type { DiagnosticRuleService } from '@provon/api/diagnostics/diagnostic-rule-service';
import type { FindingWorkItemSyncService } from '@provon/diagnostics/work-items';
import type { SystemWorkspaceCatalog } from '@provon/tenancy/workspace-store';
import type { BackgroundRuntimeConfig } from '../config/environment.js';
import {
  startPeriodicTask,
  errorMessage,
  type PeriodicTaskHandle,
  type PeriodicTaskLease,
} from './scheduler/periodic-task.js';
import type { JobRuntimeObserver } from './scheduler/job-telemetry.js';
import { runLeasedJobBatch } from './scheduler/leased-job-batch.js';

export interface FindingWorkItemSyncDependencies {
  readonly service?: Pick<FindingWorkItemSyncService, 'sync'>;
  readonly workspaceCatalog?: Pick<SystemWorkspaceCatalog, 'listProjects'>;
}

export function startFindingWorkItemSyncLoop(
  dependencies: FindingWorkItemSyncDependencies,
  config: BackgroundRuntimeConfig['findingWorkItemSync'],
  lease?: PeriodicTaskLease,
): PeriodicTaskHandle | null {
  const syncer = dependencies.service;
  const workspaceCatalog = dependencies.workspaceCatalog;
  if (!syncer || !workspaceCatalog || config.intervalMs === 0) return null;
  return startPeriodicTask({
    intervalMs: config.intervalMs,
    runImmediately: true,
    onErrorLabel: '[finding-work-item-sync] tick failed',
    ...(lease ? { lease } : {}),
    tick: async () => {
      const projects = await workspaceCatalog.listProjects();
      for (const project of projects) {
        try {
          await syncer.sync(project.id);
        } catch (error) {
          console.error('[finding-work-item-sync] project sync failed', error);
        }
      }
    },
  });
}

export function startDiagnosticsLoop(
  diagnosticRuleService:
    | Pick<DiagnosticRuleService, 'processJob' | 'processBackfillPage'>
    | undefined,
  queue: LibsqlDiagnosticsQueue | undefined,
  config: BackgroundRuntimeConfig['diagnostics'],
  observer?: JobRuntimeObserver,
): PeriodicTaskHandle | null {
  if (!queue || !diagnosticRuleService || config.intervalMs === 0) return null;
  return startPeriodicTask({
    intervalMs: config.intervalMs,
    runImmediately: true,
    onErrorLabel: '[diagnostics] tick failed',
    tick: (_stopped, signal) =>
      runLeasedJobBatch({
        queue,
        maxConcurrency: config.batchSize,
        lockMs: config.lockMs,
        signal,
        workerName: 'diagnostics',
        ...(observer ? { observer } : {}),
        handle: (claim) =>
          executeDiagnosticTask(claim.job, { diagnosticRuleService }, claim.attempts),
        shouldRetry: shouldRetryDiagnosticTaskError,
        errorMessage,
      }),
  });
}
