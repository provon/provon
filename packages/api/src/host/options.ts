import type { WarehouseUsageRecorder } from '../bindings/warehouse-usage-recorder.js';
import type { MeteredUsageLedger } from '@provon/metering-store/usage/ledger';
import type { AuthEmailDeliveryAdapter } from '@provon/auth/email-tokens/delivery';
import type { DiagnosticTaskDispatcher } from '@provon/api/diagnostics/tasks';
import type { SqlExecutor } from '@provon/meta-store/sql/executor';
import type { BlobStore } from '@provon/observability/blob-store';
import type { GatewayBaseUrlPolicy } from '@provon/gateway/providers/base-url-policy';
import type { GatewayProviderRegistry } from '@provon/gateway/providers/registry';
import type { OtlpProtobufDecoders } from '@provon/observability/otlp/protobuf';
import type { WorkspaceSessionProvider } from '../auth/workspace-session-provider.js';
import type { AuthRateLimiter } from '../auth/rate-limit.js';
import type { McpToolGateway } from '../mcp/tool-gateway.js';
import type { McpStores } from '../mcp/mcp-stores.js';
import type { McpConnectionPool } from '@provon/mcp/connection-pool';
import type { ApiDeploymentFactory } from '../deployments/route-modules.js';
import type { ObservabilityAssembly } from '../observability/services.js';
import type { GatewayRuntimeServicesFactory } from '../gateway/runtime/services.js';
import type { ManagedProviderProject } from '@provon/gateway/routing/managed-project';
import type { GatewayExecutionClient } from '../gateway/runtime/execution-client.js';
import type { GatewayModelClient } from '../gateway/runtime/model-invoker.js';
import type { GatewayTelemetrySink } from '../gateway/telemetry-sink.js';
import type { GatewayConnectionTester } from '../gateway/management/provider-key-routes.js';
import type { ApiAssemblyAdapters } from '../host-adapters/assembly-adapters.js';
import type { MetaDatabase } from '../host-adapters/meta-database.js';
import type { OperationPolicy, WorkspaceLifecycleHooks } from '../session/operation-policy.js';
import type { DiagnosisCreditsGate } from '../diagnostics/diagnostic-rule-service.js';
import type { WebhookHostnameResolver } from '../webhooks/url.js';

export interface CreateApiHostAssemblyOptions {
  deploymentTarget: string;
  accessContext?: string;
  config: {
    readonly version: string;
    readonly otlp: { readonly maxBodyBytes: number };
  };
  metaDb: MetaDatabase;
  metaSql: SqlExecutor;
  /** Aggregate-ledger + raw-warehouse usage recorder; commercial debits layer on top privately. */
  usageRecorder?: WarehouseUsageRecorder;
  /**
   * Aggregate read ledger (daily/period accumulators). Only needs the metering
   * database, so it stays available even when the raw warehouse binding is
   * absent. Usually the same instance that backs {@link usageRecorder}.
   */
  usageLedger?: MeteredUsageLedger;
  adapters: ApiAssemblyAdapters;
  blobStore?: BlobStore;
  gatewayTelemetrySink?: GatewayTelemetrySink;
  otlpProtobufDecoders?: OtlpProtobufDecoders;
  observabilityAssembly?: ObservabilityAssembly;
  gatewayBaseUrlPolicy?: GatewayBaseUrlPolicy;
  gatewayProviderRegistry?: GatewayProviderRegistry;
  workspaceOrganizationManagement?: boolean;
  /**
   * Which route modules the host is allowed to mount. Required: there is no
   * sensible default, because the choice determines which route modules the
   * deployment exposes. See `deployments/`.
   */
  appFactory: ApiDeploymentFactory;
  authSecret?: string;
  authEmailDelivery?: AuthEmailDeliveryAdapter;
  authRateLimiter?: AuthRateLimiter;
  env?: Record<string, string | undefined>;
  workspaceSessionProvider?: WorkspaceSessionProvider;
  trustedBrowserOrigins?: readonly string[];
  /**
   * Neutral workspace create-operation policy. Absent means the community
   * default (all create actions admitted); a private composition injects a
   * restricting implementation here.
   */
  operationPolicy?: OperationPolicy;
  /**
   * Neutral post-create lifecycle hooks (idempotent commercial bootstrap).
   * Absent in the community build; routes no-op when no hook was injected.
   */
  workspaceLifecycleHooks?: WorkspaceLifecycleHooks;
  includeOtlp?: boolean;
  modelInvoker?: GatewayModelClient;
  gatewayExecutionClient?: GatewayExecutionClient;
  gatewayConnectionTester?: GatewayConnectionTester;
  conversationDiagnosticTaskDispatcher?: DiagnosticTaskDispatcher;
  /**
   * Optional neutral pre-admission gate for diagnosis (finding-analysis) runs.
   * Absent means the community default: every diagnosis run is admitted and no
   * capacity accounting occurs. The gate carries no plan, balance or entitlement
   * model; private compositions inject their own implementation.
   */
  diagnosisCreditsGate?: DiagnosisCreditsGate;
  createGatewayRuntime?: GatewayRuntimeServicesFactory;
  managedProvider?: ManagedProviderProject;
  /**
   * MCP stores (Node on libSQL / Worker on D1). When supplied, the project-
   * scoped MCP management routes are mounted. Built by the entrypoint from its
   * own `metaDb` so the same stores back both management and the tool gateway.
   */
  mcpStores?: McpStores;
  /** Outbound connection pool (local on Node, an RPC client on the API Worker). */
  mcpConnectionPool?: McpConnectionPool;
  /** Tool gateway for playground agent execution (local on Node, an RPC client on Worker). */
  mcpToolGateway?: McpToolGateway;
  /**
   * Whether the MCP streamable-HTTP ingress (`mcpProxy`) runs in this process.
   * Defaults to `true`: the Node deployment mounts it in-process. The Cloudflare
   * API Worker sets `false` because the ingress is its own `provon-mcp` Worker
   * (like `includeOtlp` and the OTLP Worker).
   */
  includeMcpProxy?: boolean;
  /**
   * Whether the project MCP management API (`/v1/projects/:id/mcp/*`) is
   * mounted in this process. Defaults to `true`. Hosts that have not exposed
   * the MCP capability to users set this to `false` so the management surface
   * is absent (404) even when the MCP stores/services are wired for internal
   * use (e.g. playground agent execution).
   */
  includeMcpManagement?: boolean;
  /**
   * Runtime DNS resolver used by the webhook SSRF guard to validate that a
   * destination hostname only resolves to public addresses. The Node entrypoint
   * injects `node:dns/promises`; runtimes without a resolver (Cloudflare
   * Workers) keep literal-only validation.
   */
  webhookHostnameResolver?: WebhookHostnameResolver;
}
