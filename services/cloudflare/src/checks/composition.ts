import { DrizzleSystemWorkspaceCatalog } from '@provon/meta-store/workspace/workspace-store';
import { createChecksServices, type ChecksServices } from '@provon/api/checks/services';
import {
  createGatewayCheckModelReadinessResolver,
  type CheckModelReadinessResolver,
} from '@provon/api/checks/model-readiness';
import { cacheCheckModelReadinessResolver } from '@provon/api/checks/model-readiness-cache';
import { createGatewayManagementServices } from '@provon/api/gateway/management-services';
import type { ProjectOrganizationResolver } from '@provon/tenancy/workspace-store';
import { cacheProjectOrganizationResolutions } from '@provon/telemetry-store/tenant/tenant-telemetry';
import type { CheckCreditsGate } from '@provon/api/checks/check-rule-service';
import type { ChecksQueueRuntime } from './queue-handler.js';
import { resolveR2BlobStore } from '../platform/r2/blob-store.js';
import { createWorkerMetaDb } from '../platform/d1/meta-db.js';
import { createWorkerUsageRecorder } from '../telemetry/warehouse/usage-sink.js';
import type { ChecksEnv } from '../env.js';
import { CloudflareGatewayRuntimeClient } from '../platform/gateway-client.js';
import { createWorkerRuntimeAdapters } from '../platform/runtime-adapters.js';
import { loadWorkerConfigFromBindings } from '../config/worker-config.js';
import { createWorkerObservabilityServices } from '../telemetry/assembly.js';
import { CloudflareConversationCheckTasks } from '../platform/check-tasks.js';
import { createWorkerWebhookRuntime } from '../platform/webhooks.js';

export type ChecksRuntime = ChecksQueueRuntime;

export interface ChecksCompositionOptions {
  createCreditsGate?: (projectOrganizations: ProjectOrganizationResolver) => CheckCreditsGate;
  decorateHandlers?: (
    service: NonNullable<ChecksServices['checkRuleService']>,
    projectOrganizations: ProjectOrganizationResolver,
  ) => NonNullable<ChecksQueueRuntime['checkRuleService']>;
}

const runtimeByEnv = new WeakMap<ChecksEnv, Promise<ChecksRuntime>>();

export function getChecksRuntime(env: ChecksEnv): Promise<ChecksRuntime> {
  const cached = runtimeByEnv.get(env);
  if (cached) return cached;
  const promise = createChecksRuntime(env);
  runtimeByEnv.set(env, promise);
  void promise.catch(() => runtimeByEnv.delete(env));
  return promise;
}

export async function createChecksRuntime(
  env: ChecksEnv,
  options: ChecksCompositionOptions = {},
): Promise<ChecksRuntime> {
  const config = loadWorkerConfigFromBindings(env);
  const telemetryBackend = config.telemetryBackend;
  if (!telemetryBackend) {
    throw new Error(
      'Provon checks configuration is invalid: Missing required telemetry backend config',
    );
  }
  if (!env.PROVON_GATEWAY_RUNTIME) {
    throw new Error(
      'Provon checks configuration is invalid: Missing PROVON_GATEWAY_RUNTIME binding',
    );
  }
  if (!env.PROVON_CHECKS_COORDINATOR) {
    throw new Error(
      'Provon checks configuration is invalid: Missing PROVON_CHECKS_COORDINATOR binding',
    );
  }
  const blobStore = resolveR2BlobStore(env);
  const metaDb = createWorkerMetaDb(env);
  // project -> organization is immutable; resolve it once per isolate instead
  // of once per evidence read, model call and metering commit.
  const projectOrganizations: ProjectOrganizationResolver = cacheProjectOrganizationResolutions(
    new DrizzleSystemWorkspaceCatalog(metaDb),
  );
  const usageRecorder = createWorkerUsageRecorder(env);
  const observability = createWorkerObservabilityServices(telemetryBackend, env, {
    metaDb,
    projectOrganizations,
  });
  const gatewayRuntimeClient = new CloudflareGatewayRuntimeClient(env.PROVON_GATEWAY_RUNTIME);
  const adapters = createWorkerRuntimeAdapters(env, {
    telemetryBackend,
    otlpMaxPendingJobs: config.otlp.maxPendingJobs,
    modelInvoker: gatewayRuntimeClient,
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
  const gatewayManagement = createGatewayManagementServices({
    metaDb,
    observability,
    adapters,
  });
  // Readiness rebuilds the capability matrix and provider-key state on every
  // miss; answers for one project/model are stable within a short TTL.
  const analysisModelReadiness: CheckModelReadinessResolver = cacheCheckModelReadinessResolver(
    createGatewayCheckModelReadinessResolver({
      projectOrganizations,
      ...(gatewayManagement.gatewayProjectRuntimeResolver
        ? { projectRuntimeResolver: gatewayManagement.gatewayProjectRuntimeResolver }
        : {}),
      ...(gatewayManagement.gatewayCapabilityMatrixResolver
        ? { capabilityMatrixResolver: gatewayManagement.gatewayCapabilityMatrixResolver }
        : {}),
    }),
  );
  const conversationCheckTasks = new CloudflareConversationCheckTasks(
    env.PROVON_CHECKS_COORDINATOR,
  );
  const checksServices = createChecksServices({
    traceStore: observability.traceStore,
    usageRecorder,
    analysisStores,
    conversationEvidenceQueryService: observability.conversationEvidenceQueryService,
    jobDispatcher: conversationCheckTasks,
    ...(blobStore ? { blobStore } : {}),
    modelInvoker: gatewayRuntimeClient,
    modelReadiness: analysisModelReadiness,
    projectOrganizations,
    ...(options.createCreditsGate
      ? { checkCreditsGate: options.createCreditsGate(projectOrganizations) }
      : {}),
  });

  const { checkRuleService } = checksServices;
  if (!checkRuleService) throw new Error('Check rule runtime is not configured.');
  return {
    tasks: conversationCheckTasks,
    checkRuleService: options.decorateHandlers
      ? options.decorateHandlers(checkRuleService, projectOrganizations)
      : checkRuleService,
  };
}
