import { DrizzleSystemWorkspaceCatalog } from '@provon/meta-store/workspace/workspace-store';
import type { FindingWorkItemSyncResult } from '@provon/diagnostics/work-items';
import type { SystemWorkspaceCatalog } from '@provon/tenancy/workspace-store';
import type { DataRetentionResult } from '@provon/observability/data-retention';
import type { TelemetryRetentionPolicy } from '@provon/api/bindings/telemetry-retention-policy';
import type { WorkerScheduledTask } from '@provon/api/bindings/maintenance-policy';
import { normalizeWorkerScheduledTasks } from '@provon/api/bindings/maintenance-policy';
import { resolveR2BlobStore } from '../platform/r2/blob-store.js';
import { createWorkerMetaDb } from '../platform/d1/meta-db.js';
import type { MaintenanceEnv } from '../env.js';
import { createWorkerRuntimeAdapters } from '../platform/runtime-adapters.js';
import { loadWorkerConfigFromBindings } from '../config/worker-config.js';
import { createWorkerObservabilityServices } from '../telemetry/assembly.js';
import { runWorkerTelemetryDataRetentionOnce } from '../telemetry/retention/job.js';
import { createWorkerWebhookRuntime } from '../platform/webhooks.js';

export interface WorkerFindingWorkItemSyncService {
  sync(projectId: string, options?: { limit?: number }): Promise<FindingWorkItemSyncResult>;
}

export interface MaintenanceCompositionOptions {
  /** Commercial metering / reconciliation tasks appended after neutral tasks. */
  readonly extraScheduledTasks?: readonly WorkerScheduledTask[];
  /** Commercial retention policy injected into the neutral retention job. */
  readonly retentionPolicy?: TelemetryRetentionPolicy;
}

export interface MaintenanceRuntime {
  workspaceStore?: SystemWorkspaceCatalog;
  findingWorkItemSyncService?: WorkerFindingWorkItemSyncService;
  webhookDelivery?: { processDue(limit?: number): Promise<{ processed: number }> };
  extraScheduledTasks: WorkerScheduledTask[];
  runDataRetentionOnce(): Promise<DataRetentionResult | null>;
}

const runtimeByEnv = new WeakMap<MaintenanceEnv, Promise<MaintenanceRuntime>>();

export async function getMaintenanceRuntime(
  env: MaintenanceEnv,
  options: MaintenanceCompositionOptions = {},
): Promise<MaintenanceRuntime> {
  const cachedForEnv = runtimeByEnv.get(env);
  if (cachedForEnv) return cachedForEnv;
  const tasks = normalizeWorkerScheduledTasks(options.extraScheduledTasks);
  const runtime = buildMaintenanceRuntime(env, tasks, options.retentionPolicy);
  runtimeByEnv.set(env, runtime);
  return runtime;
}

async function buildMaintenanceRuntime(
  env: MaintenanceEnv,
  extraScheduledTasks: WorkerScheduledTask[],
  retentionPolicy: TelemetryRetentionPolicy | undefined,
): Promise<MaintenanceRuntime> {
  const config = loadWorkerConfigFromBindings(env);
  const telemetryBackend = config.telemetryBackend;
  if (!telemetryBackend) {
    throw new Error(
      'Provon scheduled maintenance configuration is invalid: Missing required telemetry backend config',
    );
  }
  const blobStore = resolveR2BlobStore(env);
  const metaDb = createWorkerMetaDb(env);
  const projectOrganizations = new DrizzleSystemWorkspaceCatalog(metaDb);
  const observability = createWorkerObservabilityServices(telemetryBackend, env, {
    metaDb,
    projectOrganizations,
  });
  const adapters = createWorkerRuntimeAdapters(env, {
    telemetryBackend,
    otlpMaxPendingJobs: config.otlp.maxPendingJobs,
  });
  const workerWebhooks = createWorkerWebhookRuntime(env);
  const analysisStores = adapters.createAnalysisStores({
    metaDb,
    traceStore: observability.traceStore,
    logStore: observability.logStore,
    metricStore: observability.metricStore,
    summaryQueryService: observability.summaryQueryService,
    ...(workerWebhooks ? { findingChangeObserver: workerWebhooks.observer } : {}),
  });

  const runtime: MaintenanceRuntime = {
    extraScheduledTasks,
    ...(analysisStores.systemWorkspaceCatalog
      ? { workspaceStore: analysisStores.systemWorkspaceCatalog }
      : {}),
    ...(analysisStores.findingWorkItemSyncService
      ? { findingWorkItemSyncService: analysisStores.findingWorkItemSyncService }
      : {}),
    ...(workerWebhooks ? { webhookDelivery: workerWebhooks.service } : {}),
    runDataRetentionOnce: () =>
      runWorkerTelemetryDataRetentionOnce({
        metaDb,
        telemetryBackend,
        dataRetention: config.dataRetention,
        env,
        ...(blobStore ? { blobStore } : {}),
        ...(retentionPolicy ? { retentionPolicy } : {}),
      }),
  };
  return runtime;
}
