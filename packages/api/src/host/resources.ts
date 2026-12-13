import { TelemetryMeteringRecorder } from '../bindings/telemetry-metering.js';
import { defaultAuthResolver } from '@provon/auth/resolver';
import type {
  ActorWorkspaceStore,
  ProjectActivationStore,
  ProjectOrganizationResolver,
  SystemWorkspaceCatalog,
} from '@provon/tenancy/workspace-store';
import { createObservabilityAssembly } from '../observability/services.js';
import { createGatewayManagementServices } from '../gateway/management-services.js';
import { createMetaStoreProjectDashboardStore } from '../dashboards/meta-store-adapter.js';
import {
  AuthenticationRouter,
  BearerTokenAuthResolver,
  CookieSessionAuthResolver,
} from '../auth/resolvers.js';
import { createPlatformServices } from './platform-services.js';
import { createDiagnosticsEnqueuers } from '../diagnostics/enqueuers.js';
import type { PlatformServicesOptions } from './types.js';
import type { CreateApiHostAssemblyOptions } from './options.js';
import { createMcpManagementService } from '../mcp/management/service.js';
import { DrizzleWebhookStore } from '@provon/meta-store/webhooks/webhook-store';
import type { MetaDb } from '@provon/meta-store/db/meta-db';
import { WebhookFindingObserver, WebhookService } from '../webhooks/service.js';
import { resolveWebhookUrlPolicy } from '../webhooks/url.js';
import {
  allowAllOperationPolicy,
  noopWorkspaceLifecycleHooks,
  type OperationPolicy,
  type WorkspaceLifecycleHooks,
} from '../session/operation-policy.js';

export function createApiHostResources(opts: CreateApiHostAssemblyOptions) {
  const observabilityAssembly =
    opts.observabilityAssembly ??
    createObservabilityAssembly({
      metaDb: opts.metaDb,
      metaSql: opts.metaSql,
      adapters: opts.adapters,
      ...(opts.blobStore ? { blobStore: opts.blobStore } : {}),
    });
  const observability = observabilityAssembly.services;
  const gatewayManagement = createGatewayManagementServices({
    metaDb: opts.metaDb,
    observability,
    adapters: opts.adapters,
  });
  const gatewayRuntime = opts.createGatewayRuntime?.({
    metaDb: opts.metaDb,
    observability,
    management: gatewayManagement,
    ...(opts.usageRecorder
      ? { telemetryMetering: new TelemetryMeteringRecorder(opts.usageRecorder) }
      : {}),
    adapters: opts.adapters,
    ...(opts.blobStore ? { blobStore: opts.blobStore } : {}),
    ...(opts.gatewayTelemetrySink ? { gatewayTelemetrySink: opts.gatewayTelemetrySink } : {}),
    ...(opts.gatewayBaseUrlPolicy ? { gatewayBaseUrlPolicy: opts.gatewayBaseUrlPolicy } : {}),
    ...(opts.gatewayProviderRegistry
      ? { gatewayProviderRegistry: opts.gatewayProviderRegistry }
      : {}),
    ...(opts.managedProvider ? { managedProvider: opts.managedProvider } : {}),
  });
  const modelInvoker = opts.modelInvoker ?? gatewayRuntime?.modelInvoker;
  const webhookService = opts.authSecret
    ? new WebhookService({
        store: new DrizzleWebhookStore(opts.metaDb as MetaDb),
        secretKey: opts.authSecret,
        urlPolicy: resolveWebhookUrlPolicy({
          allowPrivateSetting: opts.env?.PROVON_WEBHOOK_ALLOW_PRIVATE_URLS,
          deploymentTarget: opts.deploymentTarget,
          ...(opts.webhookHostnameResolver
            ? { resolveHostname: opts.webhookHostnameResolver }
            : {}),
        }),
      })
    : undefined;
  const findingChangeObserver = webhookService
    ? new WebhookFindingObserver(webhookService)
    : undefined;
  const analysisStores = opts.adapters.createAnalysisStores({
    metaDb: opts.metaDb,
    traceStore: observability.traceStore,
    logStore: observability.logStore,
    metricStore: observability.metricStore,
    summaryQueryService: observability.summaryQueryService,
    ...(modelInvoker ? { modelInvoker } : {}),
    ...(findingChangeObserver ? { findingChangeObserver } : {}),
  });
  const platformStores = opts.adapters.createPlatformStores({
    metaDb: opts.metaDb,
    metaSql: opts.metaSql,
  });
  const projectOrganizations = requireProjectOrganizationResolver(
    analysisStores.systemWorkspaceCatalog,
  );
  const { diagnosticRuleEnqueuer: diagnosticRuleService } = createDiagnosticsEnqueuers({
    analysisStores,
    conversationEvidenceQueryService: observability.conversationEvidenceQueryService,
    analysisRunHistory: observability.analysisRunHistory,
    jobDispatcher: opts.conversationDiagnosticTaskDispatcher,
    diagnosisCreditsGate: opts.diagnosisCreditsGate,
    ...(opts.env?.PROVON_INACTIVITY_DELAY_MS
      ? { inactivityDelayMs: parseInt(opts.env.PROVON_INACTIVITY_DELAY_MS, 10) }
      : {}),
  });
  const projectActivationStore = asProjectActivationStore(analysisStores.actorWorkspaceStore);
  const configuredAuthResolver = opts.adapters.createAuthResolver?.({
    metaDb: opts.metaDb,
    metaSql: opts.metaSql,
  });
  const platformServicesOptions: PlatformServicesOptions | undefined = opts.authSecret
    ? {
        env: opts.env ?? {},
        authSecret: opts.authSecret,
        adapters: opts.adapters,
        metaDatabase: { sql: opts.metaSql, drizzle: opts.metaDb },
        ...(opts.workspaceSessionProvider
          ? { workspaceSessionProvider: opts.workspaceSessionProvider }
          : {}),
        ...(opts.gatewayBaseUrlPolicy ? { gatewayBaseUrlPolicy: opts.gatewayBaseUrlPolicy } : {}),
        ...(opts.gatewayProviderRegistry
          ? { gatewayProviderRegistry: opts.gatewayProviderRegistry }
          : {}),
      }
    : undefined;
  const operationPolicy: OperationPolicy = opts.operationPolicy ?? allowAllOperationPolicy;
  const workspaceLifecycleHooks: WorkspaceLifecycleHooks =
    opts.workspaceLifecycleHooks ?? noopWorkspaceLifecycleHooks;
  const platformServices = platformServicesOptions
    ? createPlatformServices(platformServicesOptions, {
        ...(gatewayManagement.gatewayUsageLimitStore
          ? { gatewayUsageLimitStore: gatewayManagement.gatewayUsageLimitStore }
          : {}),
        ...(gatewayManagement.gatewayProviderKeyManager
          ? { gatewayProviderKeyManager: gatewayManagement.gatewayProviderKeyManager }
          : {}),
        ...(opts.authEmailDelivery ? { authEmailDelivery: opts.authEmailDelivery } : {}),
        ...(opts.authRateLimiter ? { authRateLimiter: opts.authRateLimiter } : {}),
        operationPolicy,
        workspaceLifecycleHooks,
      })
    : undefined;
  const cookieSessionAuthResolver = platformServices
    ? new CookieSessionAuthResolver(platformServices.workspaceSessionProvider)
    : undefined;
  const userAccessSessionResolver = platformServices
    ? opts.adapters.createUserAccessSessionResolver?.({
        metaDb: opts.metaDb,
        metaSql: opts.metaSql,
      })
    : undefined;
  const routeAuthResolver = cookieSessionAuthResolver
    ? new AuthenticationRouter(
        configuredAuthResolver ? new BearerTokenAuthResolver(configuredAuthResolver) : undefined,
        cookieSessionAuthResolver,
      )
    : (configuredAuthResolver ?? defaultAuthResolver());
  const dashboardStore =
    analysisStores.dashboardStore ?? createMetaStoreProjectDashboardStore(opts.metaDb);
  const systemWorkspaceCatalog = analysisStores.systemWorkspaceCatalog;
  const actorWorkspaceStore = analysisStores.actorWorkspaceStore;
  const workspaceReadModel =
    systemWorkspaceCatalog && actorWorkspaceStore
      ? {
          systemWorkspaceCatalog: systemWorkspaceCatalog as SystemWorkspaceCatalog,
          actorWorkspaceStore: actorWorkspaceStore as ActorWorkspaceStore,
          projectOrganizations: projectOrganizations,
        }
      : undefined;
  const mcpManagementService = opts.mcpStores
    ? createMcpManagementService({
        stores: opts.mcpStores,
        projectOrganizations,
        ...(opts.mcpConnectionPool ? { connectionPool: opts.mcpConnectionPool } : {}),
      })
    : undefined;
  return {
    ...(mcpManagementService ? { mcpManagementService } : {}),
    ...(webhookService ? { webhookService } : {}),
    observabilityAssembly,
    observability,
    gatewayManagement,
    gatewayRuntime,
    modelInvoker,
    analysisStores,
    platformStores,
    diagnosticRuleService,
    workspaceReadModel,
    projectActivationStore,
    configuredAuthResolver,
    platformServicesOptions,
    platformServices,
    cookieSessionAuthResolver,
    userAccessSessionResolver,
    routeAuthResolver,
    operationPolicy,
    workspaceLifecycleHooks,
    dashboardStore,
  };
}

export type ApiHostResources = ReturnType<typeof createApiHostResources>;

function requireProjectOrganizationResolver(
  value: ProjectOrganizationResolver | undefined,
): ProjectOrganizationResolver {
  if (!value) throw new Error('Project organization resolver is required for analysis services');
  return value;
}

/**
 * `ActorWorkspaceStore` implementations may also satisfy `ProjectActivationStore`.
 * Probe structurally so deployments backed by a store without activation support
 * simply omit the capability instead of failing assembly.
 */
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
