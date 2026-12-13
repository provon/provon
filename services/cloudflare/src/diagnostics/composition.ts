import { DrizzleSystemWorkspaceCatalog } from '@provon/meta-store/workspace/workspace-store';
import {
  createDiagnosticsServices,
  type DiagnosticsServices,
} from '@provon/api/diagnostics/services';
import {
  createGatewayDiagnosticModelReadinessResolver,
  type DiagnosticModelReadinessResolver,
} from '@provon/api/diagnostics/model-readiness';
import { cacheDiagnosticModelReadinessResolver } from '@provon/api/diagnostics/model-readiness-cache';
import { createGatewayManagementServices } from '@provon/api/gateway/management-services';
import type { ProjectOrganizationResolver } from '@provon/tenancy/workspace-store';
import { cacheProjectOrganizationResolutions } from '@provon/telemetry-store/tenant/tenant-telemetry';
import type { DiagnosisCreditsGate } from '@provon/api/diagnostics/diagnostic-rule-service';
import type { DiagnosticsQueueRuntime } from './queue-handler.js';
import { resolveR2BlobStore } from '../platform/r2/blob-store.js';
import { createWorkerMetaDb } from '../platform/d1/meta-db.js';
import { createWorkerUsageRecorder } from '../telemetry/warehouse/usage-sink.js';
import type { DiagnosticsEnv } from '../env.js';
import { CloudflareGatewayRuntimeClient } from '../platform/gateway-client.js';
import { createWorkerRuntimeAdapters } from '../platform/runtime-adapters.js';
import { loadWorkerConfigFromBindings } from '../config/worker-config.js';
import { createWorkerObservabilityServices } from '../telemetry/assembly.js';
import { CloudflareConversationDiagnosticTasks } from '../platform/diagnostic-tasks.js';
import { createWorkerWebhookRuntime } from '../platform/webhooks.js';

export type DiagnosticsRuntime = DiagnosticsQueueRuntime;

export interface DiagnosticsCompositionOptions {
  createCreditsGate?: (projectOrganizations: ProjectOrganizationResolver) => DiagnosisCreditsGate;
  decorateHandlers?: (
    service: NonNullable<DiagnosticsServices['diagnosticRuleService']>,
    projectOrganizations: ProjectOrganizationResolver,
  ) => NonNullable<DiagnosticsQueueRuntime['diagnosticRuleService']>;
}

const runtimeByEnv = new WeakMap<DiagnosticsEnv, Promise<DiagnosticsRuntime>>();

export function getDiagnosticsRuntime(env: DiagnosticsEnv): Promise<DiagnosticsRuntime> {
  const cached = runtimeByEnv.get(env);
  if (cached) return cached;
  const promise = createDiagnosticsRuntime(env);
  runtimeByEnv.set(env, promise);
  void promise.catch(() => runtimeByEnv.delete(env));
  return promise;
}

export async function createDiagnosticsRuntime(
  env: DiagnosticsEnv,
  options: DiagnosticsCompositionOptions = {},
): Promise<DiagnosticsRuntime> {
  const config = loadWorkerConfigFromBindings(env);
  const telemetryBackend = config.telemetryBackend;
  if (!telemetryBackend) {
    throw new Error(
      'Provon diagnostics configuration is invalid: Missing required telemetry backend config',
    );
  }
  if (!env.PROVON_GATEWAY_RUNTIME) {
    throw new Error(
      'Provon diagnostics configuration is invalid: Missing PROVON_GATEWAY_RUNTIME binding',
    );
  }
  if (!env.PROVON_DIAGNOSTICS_COORDINATOR) {
    throw new Error(
      'Provon diagnostics configuration is invalid: Missing PROVON_DIAGNOSTICS_COORDINATOR binding',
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
  const analysisModelReadiness: DiagnosticModelReadinessResolver =
    cacheDiagnosticModelReadinessResolver(
      createGatewayDiagnosticModelReadinessResolver({
        projectOrganizations,
        ...(gatewayManagement.gatewayProjectRuntimeResolver
          ? { projectRuntimeResolver: gatewayManagement.gatewayProjectRuntimeResolver }
          : {}),
        ...(gatewayManagement.gatewayCapabilityMatrixResolver
          ? { capabilityMatrixResolver: gatewayManagement.gatewayCapabilityMatrixResolver }
          : {}),
      }),
    );
  const conversationDiagnosticTasks = new CloudflareConversationDiagnosticTasks(
    env.PROVON_DIAGNOSTICS_COORDINATOR,
  );
  const diagnosticsServices = createDiagnosticsServices({
    traceStore: observability.traceStore,
    usageRecorder,
    analysisStores,
    conversationEvidenceQueryService: observability.conversationEvidenceQueryService,
    jobDispatcher: conversationDiagnosticTasks,
    ...(blobStore ? { blobStore } : {}),
    modelInvoker: gatewayRuntimeClient,
    modelReadiness: analysisModelReadiness,
    projectOrganizations,
    ...(options.createCreditsGate
      ? { diagnosisCreditsGate: options.createCreditsGate(projectOrganizations) }
      : {}),
  });

  const { diagnosticRuleService } = diagnosticsServices;
  if (!diagnosticRuleService) throw new Error('Diagnostic rule runtime is not configured.');
  return {
    tasks: conversationDiagnosticTasks,
    diagnosticRuleService: options.decorateHandlers
      ? options.decorateHandlers(diagnosticRuleService, projectOrganizations)
      : diagnosticRuleService,
  };
}
