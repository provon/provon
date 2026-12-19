import type { ApiRuntime } from './api-runtime.js';
import { TelemetryMeteringRecorder } from '@provon/api/bindings/telemetry-metering';
import { GuardrailFindingRecorder } from '@provon/api/rules/guardrail-finding-recorder';
import type { WarehouseUsageRecorder } from '@provon/api/bindings/warehouse-usage-recorder';
import type { AnalysisStores } from '@provon/api/host-adapters/store-adapters';
import {
  memoizeProjectActivation,
  type ProjectActivationStore,
} from '@provon/tenancy/workspace-store';
import { runCleanupTasks, settleWithin } from './cleanup.js';
import {
  startIngestCleanupLoop,
  startIngestWorkerLoop,
  startGatewayTelemetryWorkerLoop,
  startTraceSummaryMaterializationLoop,
} from './background/telemetry.js';
import {
  startGatewayUsageStaleReservationLoop,
  startMetaStoreMaintenanceLoop,
  startUsageReceiptMaintenanceLoop,
} from './background/maintenance.js';
import { startDiagnosticsLoop, startFindingWorkItemSyncLoop } from './background/analysis.js';
import { startWebhookDeliveryLoop } from './background/webhooks.js';
import { createOpenTelemetryJobObserver } from './background/scheduler/job-telemetry.js';
import type { PeriodicTaskHandle } from './background/scheduler/periodic-task.js';
import { createDuckDBDataRetentionRunner } from './background/telemetry-retention.js';
import type { ServerConfig } from './config/environment.js';
import type { NodeServerDatabases } from './databases.js';
import type { NodeServerResources } from './resources.js';
import type { CoordinatorLeaseFactory } from './background/scheduler/task-lease.js';

export interface CreateBackgroundServicesOptions {
  readonly runtime: ApiRuntime['runtime'];
  readonly analysisStores: AnalysisStores;
  readonly databases: NodeServerDatabases;
  readonly resources: NodeServerResources;
  readonly config: ServerConfig;
  readonly authSecret: string;
  readonly development: boolean;
  readonly coordinatorLease: CoordinatorLeaseFactory;
}

export interface BackgroundServices {
  start(): Promise<void>;
  stop(): Promise<void>;
}

export function createBackgroundServices(
  opts: CreateBackgroundServicesOptions,
): BackgroundServices {
  const usageRecorder = opts.runtime.usageRecorder as WarehouseUsageRecorder | undefined;
  if (!usageRecorder) throw new Error('Node background services require a wired usage recorder.');
  const telemetryMetering = new TelemetryMeteringRecorder(usageRecorder);
  // Background services are created once per process; the memoization set
  // therefore collapses activation writes across every ingest tick.
  const projectActivationStoreBase = asProjectActivationStore(
    opts.analysisStores.actorWorkspaceStore,
  );
  const projectActivationStore = projectActivationStoreBase
    ? memoizeProjectActivation(projectActivationStoreBase)
    : undefined;
  const jobObserver = createOpenTelemetryJobObserver();
  const coordinatorLease = opts.coordinatorLease;
  const diagnostics = {
    ...(opts.runtime.diagnosticRuleService
      ? { diagnosticRuleService: opts.runtime.diagnosticRuleService }
      : {}),
  };
  const guardrailFindingRecorder =
    opts.analysisStores.ruleStore && opts.analysisStores.findingStore
      ? new GuardrailFindingRecorder({
          ruleStore: opts.analysisStores.ruleStore,
          findingStore: opts.analysisStores.findingStore,
          spanReader: opts.runtime.observability.traceStore,
        })
      : undefined;

  const memoryRecorder = opts.runtime.memoryExtractionRecorder;

  let dataRetentionLoop: PeriodicTaskHandle | null = null;
  let ingestWorkerLoop: PeriodicTaskHandle | null = null;
  let ingestCleanupLoop: PeriodicTaskHandle | null = null;
  let gatewayTelemetryWorkerLoop: PeriodicTaskHandle | null = null;
  let traceSummaryMaterializationLoop: PeriodicTaskHandle | null = null;
  let usageReceiptMaintenanceLoop: PeriodicTaskHandle | null = null;
  let gatewayUsageStaleReservationLoop: PeriodicTaskHandle | null = null;
  let findingWorkItemSyncLoop: PeriodicTaskHandle | null = null;
  let diagnosticsLoop: PeriodicTaskHandle | null = null;
  let metaStoreMaintenanceLoop: PeriodicTaskHandle | null = null;
  let webhookDeliveryLoop: PeriodicTaskHandle | null = null;

  return {
    async start() {
      dataRetentionLoop =
        opts.config.dataRetention.intervalMs === 0
          ? null
          : createDuckDBDataRetentionRunner(opts.databases.metaDb, {
              target: {
                localPath: opts.config.telemetryBackend.localPath,
                spansTable: opts.config.telemetryBackend.spansTable,
                logsTable: opts.config.telemetryBackend.logsTable,
                metricsTable: opts.config.telemetryBackend.metricsTable,
                ...(opts.config.telemetryBackend.tenantIsolation
                  ? { tenantIsolation: opts.config.telemetryBackend.tenantIsolation }
                  : {}),
              },
              intervalMs: opts.config.dataRetention.intervalMs,
              batchSize: opts.config.dataRetention.batchSize,
              deleteTimeoutMs: opts.config.dataRetention.deleteTimeoutMs,
              maxRetries: opts.config.dataRetention.maxRetries,
              blobStore: opts.resources.blobStore,
              runImmediately: !opts.development,
              lease: coordinatorLease('data-retention', opts.config.dataRetention.intervalMs),
              onError: (error) => {
                console.error('[data-retention] failed to delete expired project data', error);
              },
            });
      ingestWorkerLoop = startIngestWorkerLoop(
        {
          telemetryMetering,
          traceStore: opts.runtime.observability.traceStore,
          logStore: opts.runtime.observability.logStore,
          metricStore: opts.runtime.observability.metricStore,
          ...(opts.runtime.ingestQueue ? { ingestQueue: opts.runtime.ingestQueue } : {}),
          ...(opts.runtime.traceSummaryMaterializationQueue
            ? {
                traceSummaryMaterializationQueue: opts.runtime.traceSummaryMaterializationQueue,
              }
            : {}),
          ...(projectActivationStore ? { projectActivationStore } : {}),
          protobufDecoders: opts.resources.otlpProtobufDecoders,
        },
        opts.resources.blobStore,
        opts.config,
      );
      ingestCleanupLoop = startIngestCleanupLoop(
        opts.runtime.ingestQueue,
        opts.config,
        coordinatorLease('ingest-cleanup', opts.config.otlp.cleanupIntervalMs),
      );
      gatewayTelemetryWorkerLoop = startGatewayTelemetryWorkerLoop(
        {
          telemetryMetering,
          traceStore: opts.runtime.observability.traceStore,
          ...(projectActivationStore ? { projectActivationStore } : {}),
          ...(opts.runtime.traceSummaryMaterializationQueue
            ? {
                traceSummaryMaterializationQueue: opts.runtime.traceSummaryMaterializationQueue,
              }
            : {}),
        },
        opts.resources.gatewayTelemetryQueue,
        opts.resources.blobStore,
        opts.config,
      );
      traceSummaryMaterializationLoop = startTraceSummaryMaterializationLoop(
        {
          traceStore: opts.runtime.observability.traceStore,
          ...(opts.runtime.traceSummaryMaterializationQueue
            ? {
                traceSummaryMaterializationQueue: opts.runtime.traceSummaryMaterializationQueue,
              }
            : {}),
          ...diagnostics,
          ...(guardrailFindingRecorder ? { guardrailFindingRecorder } : {}),
          ...(memoryRecorder ? { memoryExtractionRecorder: memoryRecorder } : {}),
        },
        opts.config.background.traceSummaryMaterialization,
      );
      gatewayUsageStaleReservationLoop = startGatewayUsageStaleReservationLoop({
        staleReservationConfig: opts.config.background.gatewayUsageStaleReservation,
        lease: coordinatorLease(
          'gateway-usage-reconciliation',
          opts.config.background.gatewayUsageStaleReservation.intervalMs,
        ),
        ...(opts.runtime.gatewayUsageMaintenance
          ? { gatewayUsageMaintenance: opts.runtime.gatewayUsageMaintenance }
          : {}),
      });
      findingWorkItemSyncLoop = startFindingWorkItemSyncLoop(
        {
          ...(opts.runtime.findingWorkItemSyncService
            ? { service: opts.runtime.findingWorkItemSyncService }
            : {}),
          ...(opts.analysisStores.systemWorkspaceCatalog
            ? { workspaceCatalog: opts.analysisStores.systemWorkspaceCatalog }
            : {}),
        },
        opts.config.background.findingWorkItemSync,
        coordinatorLease(
          'finding-work-item-sync',
          opts.config.background.findingWorkItemSync.intervalMs,
        ),
      );
      diagnosticsLoop = startDiagnosticsLoop(
        opts.runtime.diagnosticRuleProcessor,
        opts.resources.stateBackends.conversationDiagnosticTasks,
        opts.config.background.diagnostics,
        jobObserver,
      );
      webhookDeliveryLoop = startWebhookDeliveryLoop(
        opts.runtime.webhookDeliveryProcessor,
        opts.config.background.webhookDelivery,
        coordinatorLease('webhook-delivery', opts.config.background.webhookDelivery.intervalMs),
      );
      metaStoreMaintenanceLoop = startMetaStoreMaintenanceLoop(
        opts.databases.metaDb,
        opts.config.background.metaStoreMaintenance,
        coordinatorLease(
          'meta-store-maintenance',
          opts.config.background.metaStoreMaintenance.intervalMs,
        ),
      );
      usageReceiptMaintenanceLoop = startUsageReceiptMaintenanceLoop({
        usageLedger: opts.databases.usageLedger,
        usageRecorder,
        intervalMs: opts.config.metering.maintenanceIntervalMs,
        lease: coordinatorLease(
          'usage-receipt-maintenance',
          opts.config.metering.maintenanceIntervalMs,
        ),
      });
    },
    stop: () =>
      stopBackgroundLoops([
        dataRetentionLoop,
        ingestWorkerLoop,
        ingestCleanupLoop,
        gatewayTelemetryWorkerLoop,
        traceSummaryMaterializationLoop,
        usageReceiptMaintenanceLoop,
        gatewayUsageStaleReservationLoop,
        findingWorkItemSyncLoop,
        diagnosticsLoop,
        metaStoreMaintenanceLoop,
        webhookDeliveryLoop,
      ]),
  };
}

/** Per-loop budget for an in-flight tick to settle during graceful shutdown. */
const BACKGROUND_LOOP_STOP_GRACE_MS = 5_000;

async function stopBackgroundLoops(
  loops: ReadonlyArray<{ stop(): Promise<void> } | null | undefined>,
): Promise<void> {
  await runCleanupTasks(
    loops.flatMap((loop) =>
      loop ? [() => settleWithin(() => loop.stop(), BACKGROUND_LOOP_STOP_GRACE_MS)] : [],
    ),
    'Failed to stop runtime loops',
  );
}

function asProjectActivationStore(value: unknown): ProjectActivationStore | undefined {
  if (
    value &&
    typeof value === 'object' &&
    'markProjectActivated' in value &&
    typeof value.markProjectActivated === 'function'
  ) {
    return value as ProjectActivationStore;
  }
  return undefined;
}
