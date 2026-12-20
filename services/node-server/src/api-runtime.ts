import { DrizzleRuleStore } from '@provon/meta-store/rules/rule-store';
import { createRuleBackedToolCheckPolicySource } from '@provon/api/mcp/tool-check-settings';
import { createDiagnosticsServices } from '@provon/api/diagnostics/services';
import { createGatewayDiagnosticModelReadinessResolver } from '@provon/api/diagnostics/model-readiness';
import { cacheDiagnosticModelReadinessResolver } from '@provon/api/diagnostics/model-readiness-cache';
import type { DiagnosticRuleService } from '@provon/api/diagnostics/diagnostic-rule-service';
import { MemoryService } from '@provon/api/memory/memory-service';
import { MemoryExtractionExecutor } from '@provon/api/memory/memory-extraction';
import {
  MemoryExtractionRecorderImpl,
  TraceConversationEvidenceReader,
  type MemoryExtractionRecorder,
} from '@provon/api/memory/memory-extraction-recorder';
import { GatewayMemoryModel } from '@provon/api/memory/gateway-memory-model';
import { TraceStoreMemoryExtractionSpanSink } from '@provon/api/memory/memory-extraction-span';
import { DrizzleMemoryStore } from '@provon/meta-store/memory/memory-store';
import {
  createApiHostAssembly,
  type ApiAssemblyAdapters,
  type ApiHostAssembly,
} from '@provon/api/host/assembly';
import { testGatewayProviderConnection } from '@provon/api/gateway/management/provider-connection-test';
import type { AnalysisStores } from '@provon/api/host-adapters/store-adapters';
import {
  createGatewayRuntimeServices,
  type GatewayRuntimeServices,
} from '@provon/api/gateway/runtime/services';
import { parseWorkbenchOrigins } from '@provon/api/auth/workbench-origins';
import { WarehouseUsageRecorder } from '@provon/api/bindings/warehouse-usage-recorder';
import { createObservabilityAssembly } from '@provon/api/observability/services';
import { InMemoryAuthRateLimiter } from '@provon/api/auth/in-memory-rate-limiter';
import { createMcpStores } from '@provon/api/mcp/mcp-stores';
import { lookup } from 'node:dns/promises';
import { registerBuiltInHostedTools } from '@provon/mcp/hosted';
import { createNodeMcpToolGateway } from './platform/mcp/tool-gateway.js';
import { createTenantUsageFactSink } from './platform/duckdb/usage-sink.js';
import { createUsageAggregateRebuilder } from './platform/duckdb/usage-rebuild.js';
import type { ServerConfig } from './config/environment.js';
import type { NodeServerProductModules } from './server-types.js';
import type { NodeServerDatabases } from './databases.js';
import type { NodeServerResources } from './resources.js';

export interface CreateApiRuntimeOptions {
  readonly deploymentTarget: string;
  readonly productModules: NodeServerProductModules;
  readonly config: ServerConfig;
  readonly databases: NodeServerDatabases;
  readonly resources: NodeServerResources;
  readonly authSecret: string;
  readonly authEnv: Record<string, string | undefined>;
}

export interface ApiRuntime {
  readonly runtime: ApiHostAssembly & {
    diagnosticRuleProcessor?: DiagnosticRuleService;
    /** Trace-driven memory extraction recorder used by the materialization loop. */
    memoryExtractionRecorder?: MemoryExtractionRecorder;
    /** On-demand aggregate rebuild from the raw DuckDB warehouse (manual only). */
    usageAggregateRebuilder: ReturnType<typeof createUsageAggregateRebuilder>;
  };
  readonly analysisStores: AnalysisStores;
  readonly gatewayRuntime?: GatewayRuntimeServices;
}

export function createApiRuntime(opts: CreateApiRuntimeOptions): ApiRuntime {
  let analysisStores: AnalysisStores | undefined;
  const apiAdapters: ApiAssemblyAdapters = {
    ...opts.resources.apiAssemblyAdapters,
    createAnalysisStores(input) {
      const stores = opts.resources.apiAssemblyAdapters.createAnalysisStores(input);
      analysisStores = stores;
      return stores;
    },
  };
  const observabilityAssembly = createObservabilityAssembly({
    metaDb: opts.databases.metaDb,
    metaSql: opts.databases.metaSql,
    adapters: opts.resources.apiAssemblyAdapters,
    ...(opts.resources.blobStore ? { blobStore: opts.resources.blobStore } : {}),
  });

  let gatewayRuntime: GatewayRuntimeServices | undefined;
  const mcpStores = createMcpStores({
    metaDb: opts.databases.metaDb,
    credentialSecretKey: opts.authSecret,
  });

  // Hosted tools: built-in, platform-neutral capabilities. Node injects its DNS
  // resolver for SSRF checks.
  const hostedRegistry = opts.resources.mcpHostedRegistry;
  registerBuiltInHostedTools(hostedRegistry, {
    resolveHostname: async (hostname) =>
      (await lookup(hostname, { all: true })).map((entry) => entry.address),
  });

  const mcpToolGateway = createNodeMcpToolGateway({
    ...mcpStores,
    pool: opts.resources.mcpConnectionPool,
    hostedRegistry,
    guardrail: opts.resources.mcpGuardrail,
    toolCheckSettings: createRuleBackedToolCheckPolicySource(
      new DrizzleRuleStore(opts.databases.metaDb),
    ),
    toolCheckModelClient: () => gatewayRuntime?.modelInvoker,
    outboundUrlPolicy: opts.resources.mcpConnectionPool.outboundUrlPolicy,
  });
  const rawUsageSink = createTenantUsageFactSink(
    opts.config.telemetryBackend,
    opts.resources.duckDBConnections,
  );
  const usageRecorder = new WarehouseUsageRecorder(opts.databases.usageLedger, rawUsageSink);
  const usageAggregateRebuilder = createUsageAggregateRebuilder(
    opts.config.telemetryBackend,
    opts.resources.duckDBConnections,
    opts.databases.usageLedger,
  );

  const runtime = createApiHostAssembly({
    deploymentTarget: opts.deploymentTarget,
    config: opts.config,
    metaDb: opts.databases.metaDb,
    metaSql: opts.databases.metaSql,
    usageRecorder,
    adapters: apiAdapters,
    blobStore: opts.resources.blobStore,
    ...(opts.resources.gatewayTelemetryQueue
      ? { gatewayTelemetrySink: opts.resources.gatewayTelemetryQueue }
      : {}),
    otlpProtobufDecoders: opts.resources.otlpProtobufDecoders,
    observabilityAssembly,
    gatewayProviderRegistry: opts.resources.gatewayProviderRegistry,
    gatewayBaseUrlPolicy: opts.resources.gatewayBaseUrlPolicy,
    createGatewayRuntime(input) {
      gatewayRuntime = createGatewayRuntimeServices(input);
      return gatewayRuntime;
    },
    workspaceOrganizationManagement: opts.productModules.organizationManagement,
    appFactory: opts.productModules.apiAppFactory,
    authSecret: opts.authSecret,
    authRateLimiter: new InMemoryAuthRateLimiter(),
    env: opts.authEnv,
    webhookHostnameResolver: async (hostname) =>
      (await lookup(hostname, { all: true })).map((entry) => entry.address),
    trustedBrowserOrigins: parseWorkbenchOrigins(opts.authEnv.PROVON_WORKBENCH_ORIGINS),
    gatewayConnectionTester: testGatewayProviderConnection,
    ...(opts.resources.stateBackends.conversationDiagnosticTasks
      ? {
          conversationDiagnosticTaskDispatcher:
            opts.resources.stateBackends.conversationDiagnosticTasks,
        }
      : {}),
    mcpStores,
    mcpConnectionPool: opts.resources.mcpConnectionPool,
    mcpToolGateway,
    // MCP is not exposed to users yet (mirrors workbenchHosts.*.capabilities.mcp
    // = false). Keep the stores/tool gateway wired for internal playground agent
    // execution, but do not mount the management API or the /mcp/v1 ingress.
    includeMcpManagement: false,
    includeMcpProxy: false,
    ...(opts.config.managedProvider
      ? { managedProvider: opts.config.managedProvider.project }
      : {}),
    ...(opts.config.guardrailPseudonymizationKey
      ? { pseudonymizationKeys: { primary: opts.config.guardrailPseudonymizationKey } }
      : {}),
  });
  if (!analysisStores) {
    throw new Error('API assembly did not provide Node control stores.');
  }

  // Mirrors the Cloudflare composition: the reviewer's auto→default-decision-model
  // fallback needs the same readiness probe the dashboard already reports.
  const projectOrganizations = runtime.workspaceReadModel!.projectOrganizations;
  const analysisModelReadiness = cacheDiagnosticModelReadinessResolver(
    createGatewayDiagnosticModelReadinessResolver({
      projectOrganizations,
      ...(runtime.gatewayManagement.gatewayProjectRuntimeResolver
        ? { projectRuntimeResolver: runtime.gatewayManagement.gatewayProjectRuntimeResolver }
        : {}),
      ...(runtime.gatewayManagement.gatewayCapabilityMatrixResolver
        ? { capabilityMatrixResolver: runtime.gatewayManagement.gatewayCapabilityMatrixResolver }
        : {}),
    }),
  );

  const memoryEvidence = runtime.observability.conversationEvidenceQueryService;
  const memoryExtractionRecorder =
    analysisStores.ruleStore && memoryEvidence && gatewayRuntime?.modelInvoker
      ? new MemoryExtractionRecorderImpl(
          memoryEvidence,
          new MemoryExtractionExecutor({
            ruleStore: analysisStores.ruleStore,
            memoryService: new MemoryService(new DrizzleMemoryStore(opts.databases.metaDb)),
            evidence: new TraceConversationEvidenceReader(memoryEvidence),
            model: new GatewayMemoryModel({
              modelClient: gatewayRuntime.modelInvoker,
              projectOrganizations,
            }),
          }),
          {
            spanSink: new TraceStoreMemoryExtractionSpanSink(runtime.observability.traceStore),
          },
        )
      : undefined;

  return {
    runtime: {
      ...runtime,
      diagnosticRuleProcessor: createDiagnosticsServices({
        traceStore: runtime.observability.traceStore,
        usageRecorder,
        analysisStores,
        projectOrganizations,
        conversationEvidenceQueryService: runtime.observability.conversationEvidenceQueryService,
        jobDispatcher: opts.resources.stateBackends.conversationDiagnosticTasks,
        blobStore: opts.resources.blobStore,
        modelInvoker: gatewayRuntime?.modelInvoker,
        modelReadiness: analysisModelReadiness,
      }).diagnosticRuleService,
      ...(memoryExtractionRecorder ? { memoryExtractionRecorder } : {}),
      usageAggregateRebuilder,
    },
    analysisStores,
    ...(gatewayRuntime ? { gatewayRuntime } : {}),
  };
}
