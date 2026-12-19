import type { ApiRouteModules } from '../deployments/route-modules.js';
import { ENABLED_OTLP_SIGNALS } from '@provon/observability/ingest/queue';
import { prepareNormalizedTelemetrySpanForWrite } from '@provon/observability/telemetry-span-write';
import { WorkspaceSessionUserResolver } from '../workspace/session-user-resolver.js';
import type { CreateApiHostAssemblyOptions } from './options.js';
import type { ApiHostResources } from './resources.js';
import { FindingsDashboardQueryService } from '../dashboards/findings-query-service.js';
import { ViewRoutingDashboardQueryService } from '../dashboards/view-routing-query-service.js';
import { TraceBackedToolCallHistoryReader } from '../guard/trace-tool-call-history.js';
import { commitGatewayTelemetryRecords } from '../gateway/telemetry-commit.js';
import { RulesService } from '../rules/rules-service.js';
import { MemoryService } from '../memory/memory-service.js';
import { DrizzleMemoryStore } from '@provon/meta-store/memory/memory-store';
import type { MetaDb } from '@provon/meta-store/db/meta-db';
import type { OTelSpan } from '@provon/telemetry-schema';

export function createApiHostRouteModules(
  opts: CreateApiHostAssemblyOptions,
  resources: ApiHostResources,
): ApiRouteModules {
  const {
    observabilityAssembly,
    observability,
    gatewayManagement,
    gatewayRuntime,
    analysisStores,
    diagnosticRuleService,
    projectActivationStore,
    platformServices,
    cookieSessionAuthResolver,
    userAccessSessionResolver,
    routeAuthResolver,
    operationPolicy,
    workspaceLifecycleHooks,
    dashboardStore,
  } = resources;

  const gatewayManagementRoutes: NonNullable<ApiRouteModules['gatewayManagement']> = {
    authResolver: routeAuthResolver,
    ...(gatewayManagement.gatewayProjectRuntimeResolver
      ? { projectRuntimeResolver: gatewayManagement.gatewayProjectRuntimeResolver }
      : {}),
    ...(gatewayManagement.gatewayCapabilityMatrixResolver
      ? { capabilityMatrixResolver: gatewayManagement.gatewayCapabilityMatrixResolver }
      : {}),
    ...(gatewayManagement.gatewayProviderKeyManager
      ? { providerKeyManager: gatewayManagement.gatewayProviderKeyManager }
      : {}),
    ...(gatewayManagement.gatewayProviderModelDiscovery
      ? {
          discoverModels: gatewayManagement.gatewayProviderModelDiscovery.discoverByKey,
          enableDiscoveredModels: gatewayManagement.gatewayProviderModelDiscovery.enableModels,
        }
      : {}),
    ...(opts.gatewayBaseUrlPolicy ? { baseUrlPolicy: opts.gatewayBaseUrlPolicy } : {}),
    ...(opts.gatewayProviderRegistry ? { providerRegistry: opts.gatewayProviderRegistry } : {}),
    ...(opts.gatewayConnectionTester ? { testConnection: opts.gatewayConnectionTester } : {}),
  };
  const gatewayProxyRoutes: ApiRouteModules['gatewayProxy'] = gatewayRuntime
    ? {
        ...gatewayRuntime.routes,
        authResolver: routeAuthResolver,
        ...(observabilityAssembly.traceSummaryMaterializationQueue
          ? {
              traceSummaryMaterializationQueue:
                observabilityAssembly.traceSummaryMaterializationQueue,
            }
          : {}),
        ...(projectActivationStore ? { projectActivationStore } : {}),
      }
    : undefined;

  const spansDashboardQueryService = observability.dashboardQueryService;
  const findingsStore = analysisStores.findingStore;
  const dashboardQueryService = findingsStore
    ? new ViewRoutingDashboardQueryService({
        spans: spansDashboardQueryService,
        findings: new FindingsDashboardQueryService(findingsStore),
      })
    : spansDashboardQueryService;

  const rulesService = analysisStores.ruleStore
    ? new RulesService(analysisStores.ruleStore)
    : undefined;

  const memoryService = opts.metaDb
    ? new MemoryService(new DrizzleMemoryStore(opts.metaDb as MetaDb))
    : undefined;

  const writeGuardrailModelReviewTrace = async (input: {
    organizationId: string;
    projectId: string;
    traceId: string;
    spans: readonly OTelSpan[];
    startedAtMs: number;
    endedAtMs: number;
  }): Promise<void> => {
    await commitGatewayTelemetryRecords({
      origin: 'internal',
      organizationId: input.organizationId,
      projectId: input.projectId,
      traceId: input.traceId,
      startedAtMs: input.startedAtMs,
      activatedAtMs: input.endedAtMs,
      preparedSpans: input.spans.map(prepareNormalizedTelemetrySpanForWrite),
      meteredSpans: input.spans,
      traceStore: observability.traceStore,
      ...(projectActivationStore ? { projectActivationStore } : {}),
      ...(observabilityAssembly.traceSummaryMaterializationQueue
        ? {
            traceSummaryMaterializationQueue:
              observabilityAssembly.traceSummaryMaterializationQueue,
          }
        : {}),
    });
  };

  // The same conversation evidence port that backs diagnostic scheduling;
  // Node (DuckDB) and Cloudflare (Basin) both provide it. Deployments without
  // the query service keep the eval delta-only path.
  const toolCallHistoryReader = observability.conversationEvidenceQueryService
    ? new TraceBackedToolCallHistoryReader(observability.conversationEvidenceQueryService)
    : undefined;

  const toolCallPreOptions = gatewayManagement.gatewayToolCheckPolicySource
    ? {
        settings: gatewayManagement.gatewayToolCheckPolicySource,
        ...(resources.modelInvoker ? { modelClient: resources.modelInvoker } : {}),
        writeModelReviewTrace: writeGuardrailModelReviewTrace,
        ...(toolCallHistoryReader ? { historyReader: toolCallHistoryReader } : {}),
      }
    : undefined;

  const guardRoutes = toolCallPreOptions
    ? {
        authResolver: routeAuthResolver,
        toolCallPre: toolCallPreOptions,
      }
    : undefined;

  return {
    ...(guardRoutes ? { guard: guardRoutes } : {}),
    traces: {
      authResolver: routeAuthResolver,
      traceStore: observability.traceStore,
      summaryQueryService: observability.summaryQueryService,
      ...(opts.blobStore ? { blobStore: opts.blobStore } : {}),
    },
    modelPricing: {
      authResolver: routeAuthResolver,
      ...(gatewayManagement.modelPricingStore
        ? { store: gatewayManagement.modelPricingStore }
        : {}),
    },
    dashboards: {
      authResolver: routeAuthResolver,
      store: dashboardStore,
      queryService: dashboardQueryService,
    },
    telemetry: {
      authResolver: routeAuthResolver,
      logStore: observability.logStore,
      metricStore: observability.metricStore,
    },
    gatewayManagement: gatewayManagementRoutes,
    ...(gatewayProxyRoutes ? { gatewayProxy: gatewayProxyRoutes } : {}),
    ...(analysisStores.actorWorkspaceStore && analysisStores.systemWorkspaceCatalog
      ? {
          workspace: {
            authResolver: routeAuthResolver,
            store: analysisStores.actorWorkspaceStore,
            catalog: analysisStores.systemWorkspaceCatalog,
            operationPolicy,
            workspaceLifecycleHooks,
            ...(platformServices && cookieSessionAuthResolver
              ? {
                  sessionServices: {
                    sessionUserResolver: new WorkspaceSessionUserResolver(
                      cookieSessionAuthResolver,
                      userAccessSessionResolver,
                    ),
                    workspace: platformServices.workspace,
                    accountSettings: platformServices.accountSettings,
                    organizationManagement: platformServices.organizationManagement,
                    projectApiKeys: platformServices.projectApiKeys,
                    projectConnectors: platformServices.projectConnectors,
                    projectSettings: platformServices.projectSettings,
                    connectorAuthorization: platformServices.connectorAuthorization,
                    github: platformServices.github,
                    auth: platformServices.auth,
                    ...(platformServices.authRateLimiter
                      ? { authRateLimiter: platformServices.authRateLimiter }
                      : {}),
                    gateway: platformServices.gateway,
                    guardrailModelClient: resources.modelInvoker,
                    ...(rulesService ? { rulesService } : {}),
                    connectorStateSecret: platformServices.connectorStateSecret,
                    env: opts.env ?? {},
                  },
                }
              : {}),
            ...(opts.workspaceOrganizationManagement !== undefined
              ? { organizationManagement: opts.workspaceOrganizationManagement }
              : {}),
          },
        }
      : {}),
    ...(analysisStores.findingStore && analysisStores.findingWorkItemStore
      ? {
          diagnostics: {
            authResolver: routeAuthResolver,
            findingStore: analysisStores.findingStore,
            findingWorkItemStore: analysisStores.findingWorkItemStore,
            ...(diagnosticRuleService ? { ruleService: diagnosticRuleService } : {}),
            ...(analysisStores.findingHandoffService
              ? { findingHandoffService: analysisStores.findingHandoffService }
              : {}),
            ...(analysisStores.findingWorkItemSyncService
              ? { findingWorkItemSyncService: analysisStores.findingWorkItemSyncService }
              : {}),
          },
        }
      : {}),
    ...(rulesService
      ? {
          rules: {
            authResolver: routeAuthResolver,
            service: rulesService,
          },
        }
      : {}),
    ...(memoryService
      ? {
          memory: {
            authResolver: routeAuthResolver,
            service: memoryService,
          },
        }
      : {}),
    ...(analysisStores.playgroundStore &&
    (gatewayRuntime || opts.gatewayExecutionClient) &&
    opts.mcpToolGateway
      ? {
          playground: {
            authResolver: routeAuthResolver,
            executionClient: opts.gatewayExecutionClient ?? gatewayRuntime!.executionClient,
            playgroundStore: analysisStores.playgroundStore,
            mcpToolGateway: opts.mcpToolGateway,
          },
        }
      : {}),
    ...(opts.includeOtlp !== false && opts.blobStore && observabilityAssembly.ingestQueue
      ? {
          otlp: {
            authResolver: routeAuthResolver,
            maxBodyBytes: opts.config.otlp.maxBodyBytes,
            blobStore: opts.blobStore,
            ingestQueue: observabilityAssembly.ingestQueue,
            enabledSignals: ENABLED_OTLP_SIGNALS,
            ...(opts.otlpProtobufDecoders
              ? { otlpProtobufDecoders: opts.otlpProtobufDecoders }
              : {}),
          },
        }
      : {}),
    ...(opts.includeMcpManagement !== false && resources.mcpManagementService
      ? {
          mcpManagement: {
            authResolver: routeAuthResolver,
            service: resources.mcpManagementService,
          },
        }
      : {}),
    ...(opts.includeMcpProxy !== false && opts.mcpToolGateway
      ? {
          mcpProxy: {
            authResolver: routeAuthResolver,
            toolGateway: opts.mcpToolGateway,
          },
        }
      : {}),
    ...(resources.webhookService
      ? {
          webhooks: {
            authResolver: routeAuthResolver,
            service: resources.webhookService,
          },
        }
      : {}),
  };
}
