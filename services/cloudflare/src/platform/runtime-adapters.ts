import { DrizzleSystemWorkspaceCatalog } from '@provon/meta-store/workspace/workspace-store';
import { createMetaStoreApiAssemblyAdapters } from '@provon/api/deployments/meta-store-adapters';
import type { ApiAssemblyAdapters } from '@provon/api/host-adapters/assembly-adapters';
import {
  CloudflareIngestQueue,
  type CloudflareIngestExhaustionSink,
} from './queues/ingest-queue.js';
import {
  CloudflareTraceSummaryMaterializationQueue,
  type CloudflareSummaryExhaustionSink,
  type CloudflareTraceSummaryMaterializationDeadLetterRecord,
  type CloudflareTraceSummaryMaterializationMessage,
} from './queues/trace-summary-materialization-queue.js';
import type { CloudflareQueueBinding } from './queues/queue-message.js';
import {
  createWorkerObservabilityServices,
  type WorkerObservabilityBindings,
} from '../telemetry/assembly.js';
import { CloudflareD1IngestAdmissionStateStore } from './d1/ingest-admission-state.js';
import { createWorkerMetaDb } from './d1/meta-db.js';
import { backendStringEnv, resolveAuthSecret } from './auth/auth-secret.js';
import type { IngestDeadLetterJob, IngestJob } from '@provon/observability/ingest/queue';
import type { GatewayModelClient } from '@provon/api/gateway/runtime/model-invoker';
import type { GatewayModelUsageHook } from '@provon/gateway/usage/types';
import type { GatewayUsageRuntimeStateStore } from '@provon/gateway/usage/limits';
import type { TelemetryQueryExecutor } from '@provon/telemetry-store/sql/query-executor';
import type { TelemetryWarehouseExecutor } from '@provon/telemetry-store/warehouse';
import type { AuthResolver } from '@provon/auth/resolver';
import { createD1SqlExecutor } from './d1/sql-executor.js';
import type { BasinSqlTelemetryConfig } from '../config/worker-config.js';
import { cacheProjectOrganizationResolutions } from '@provon/telemetry-store/tenant/tenant-telemetry';

export interface WorkerRuntimeBindings extends WorkerObservabilityBindings {
  PROVON_AUTH_SECRET?: string;
  PROVON_META_DB?: D1Database;
  PROVON_METERING_DB?: D1Database;
  PROVON_INGEST_QUEUE?: CloudflareQueueBinding<IngestJob>;
  PROVON_INGEST_DLQ?: CloudflareQueueBinding<IngestDeadLetterJob>;
  PROVON_TELEMETRY_SUMMARY_QUEUE?: CloudflareQueueBinding<CloudflareTraceSummaryMaterializationMessage>;
  PROVON_TELEMETRY_SUMMARY_DLQ?: CloudflareQueueBinding<CloudflareTraceSummaryMaterializationDeadLetterRecord>;
}

export interface WorkerRuntimeAdapterOptions {
  readonly telemetryBackend: BasinSqlTelemetryConfig;
  readonly otlpMaxPendingJobs?: number;
  readonly enableTraceSummaryMaterializationQueue?: boolean;
  readonly modelInvoker?: GatewayModelClient;
  readonly gatewayUsageRuntimeState?: GatewayUsageRuntimeStateStore;
  readonly gatewayModelUsageHook?: GatewayModelUsageHook;
  readonly telemetryReadExecutor?: TelemetryQueryExecutor;
  readonly telemetryWriteExecutor?: TelemetryWarehouseExecutor;
  /** Durable terminal sink for exhausted ingest jobs (manifest primary). */
  readonly ingestExhaustionSink?: CloudflareIngestExhaustionSink;
  /** Durable terminal sink for exhausted summary materialization jobs. */
  readonly summaryExhaustionSink?: CloudflareSummaryExhaustionSink;
}

export function createWorkerRuntimeAdapters(
  env: WorkerRuntimeBindings,
  options: WorkerRuntimeAdapterOptions,
): ApiAssemblyAdapters {
  const credentialSecretKey = resolveAuthSecret(backendStringEnv(env));
  return createMetaStoreApiAssemblyAdapters({
    credentialSecretKey,
    environment: backendStringEnv(env),
    ...(options.modelInvoker ? { modelInvoker: options.modelInvoker } : {}),
    ...(options.gatewayUsageRuntimeState
      ? { gatewayUsageRuntimeState: options.gatewayUsageRuntimeState }
      : {}),
    ...(options.gatewayModelUsageHook
      ? { gatewayModelUsageHook: options.gatewayModelUsageHook }
      : {}),
    createIngestQueue: () =>
      env.PROVON_INGEST_QUEUE
        ? new CloudflareIngestQueue({
            binding: env.PROVON_INGEST_QUEUE,
            ...(env.PROVON_META_DB
              ? {
                  admissionState: new CloudflareD1IngestAdmissionStateStore(
                    env.PROVON_META_DB,
                    new DrizzleSystemWorkspaceCatalog(createWorkerMetaDb(env)),
                  ),
                }
              : {}),
            ...(options.otlpMaxPendingJobs ? { maxPendingJobs: options.otlpMaxPendingJobs } : {}),
            ...(env.PROVON_INGEST_DLQ ? { deadLetterBinding: env.PROVON_INGEST_DLQ } : {}),
            ...(options.ingestExhaustionSink
              ? { exhaustionSink: options.ingestExhaustionSink }
              : {}),
          })
        : undefined,
    createTraceSummaryMaterializationQueue: () =>
      options.enableTraceSummaryMaterializationQueue && env.PROVON_TELEMETRY_SUMMARY_QUEUE
        ? new CloudflareTraceSummaryMaterializationQueue({
            binding: env.PROVON_TELEMETRY_SUMMARY_QUEUE,
            ...(env.PROVON_TELEMETRY_SUMMARY_DLQ
              ? { deadLetterBinding: env.PROVON_TELEMETRY_SUMMARY_DLQ }
              : {}),
            ...(options.summaryExhaustionSink
              ? { exhaustionSink: options.summaryExhaustionSink }
              : {}),
          })
        : undefined,
    createObservabilityServices: ({ metaDb }) => {
      const workerMetaDb = metaDb as ReturnType<typeof createWorkerMetaDb>;
      return createWorkerObservabilityServices(options.telemetryBackend, env, {
        metaDb: workerMetaDb,
        // project -> organization is immutable; share one per-isolate cache
        // across the query services and append-only stores so a request
        // resolves it at most once instead of once per telemetry query.
        projectOrganizations: cacheProjectOrganizationResolutions(
          new DrizzleSystemWorkspaceCatalog(workerMetaDb),
        ),
        ...(options.telemetryReadExecutor ? { readExecutor: options.telemetryReadExecutor } : {}),
        ...(options.telemetryWriteExecutor
          ? { writeExecutor: options.telemetryWriteExecutor }
          : {}),
      });
    },
  });
}

/**
 * Builds the neutral public API-key/access-token resolver from the bound
 * metadata D1. Gateway workers use this instead of an unauthenticated default
 * when the metadata binding exists; callers fall back to the rejecting default
 * resolver only when production bindings are absent in narrow test fixtures.
 */
export function createWorkerAuthResolver(env: WorkerRuntimeBindings): AuthResolver | undefined {
  if (!env.PROVON_META_DB) return undefined;
  const metaDb = createWorkerMetaDb({ PROVON_META_DB: env.PROVON_META_DB });
  const metaSql = createD1SqlExecutor(env.PROVON_META_DB);
  const adapters = createMetaStoreApiAssemblyAdapters({
    credentialSecretKey: env.PROVON_AUTH_SECRET ?? '',
    environment: backendStringEnv(env),
    createObservabilityServices: () => {
      throw new Error('Standalone worker auth resolver does not construct observability services');
    },
  });
  return adapters.createAuthResolver?.({ metaDb, metaSql });
}
