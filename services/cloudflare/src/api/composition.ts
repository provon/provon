import { createApiHostAssembly, type ApiHostAssembly } from '@provon/api/host/assembly';
import { createWorkerDeployment } from '@provon/api/deployments/worker';
import { parseWorkbenchOrigins } from '@provon/api/auth/workbench-origins';
import { createMcpStores } from '@provon/api/mcp/mcp-stores';
import {
  CloudflareMcpConnectionPoolClient,
  CloudflareMcpToolGatewayClient,
} from '../platform/mcp/runtime-client.js';
import { resolveR2BlobStore } from '../platform/r2/blob-store.js';
import { createRequiredD1SqlExecutor } from '../platform/d1/sql-executor.js';
import { createWorkerMetaDb } from '../platform/d1/meta-db.js';
import { createWorkerUsageRecorder } from '../telemetry/warehouse/usage-sink.js';
import type { ApiEnv } from '../env.js';
import { backendStringEnv, resolveAuthSecret } from '../platform/auth/auth-secret.js';
import { createWorkerRuntimeAdapters } from '../platform/runtime-adapters.js';
import { loadWorkerConfigFromBindings } from '../config/worker-config.js';
import { CloudflareGatewayRuntimeClient } from '../platform/gateway-client.js';
import { CloudflareConversationDiagnosticTasks } from '../platform/diagnostic-tasks.js';
import { CloudflareAuthEmailDelivery } from '../platform/email/email-sender.js';
import { CloudflareAuthRateLimiter } from '../platform/auth/rate-limiter.js';
import { createDeploymentProviderRegistry } from '@provon/gateway/providers/registry';
import { managedProviderModelNames } from '@provon/api/gateway/runtime/managed-provider';

const runtimeByEnv = new WeakMap<ApiEnv, ApiHostAssembly>();

export function getApiRuntime(env: ApiEnv): ApiHostAssembly {
  const cachedForEnv = runtimeByEnv.get(env);
  if (cachedForEnv) return cachedForEnv;

  const config = loadWorkerConfigFromBindings(env);
  const telemetryBackend = config.telemetryBackend;
  if (!telemetryBackend) {
    throw new Error('Telemetry backend config is required for workspace telemetry storage');
  }
  if (!env.PROVON_DIAGNOSTICS_COORDINATOR) {
    throw new Error(
      'Provon API worker configuration is invalid: Missing PROVON_DIAGNOSTICS_COORDINATOR binding',
    );
  }
  if (!env.PROVON_GATEWAY_RUNTIME) {
    throw new Error(
      'Provon API worker configuration is invalid: Missing PROVON_GATEWAY_RUNTIME binding',
    );
  }
  if (!env.PROVON_MCP) {
    throw new Error('Provon API worker configuration is invalid: Missing PROVON_MCP binding');
  }
  const metaSql = createRequiredD1SqlExecutor(env);
  const metaDb = createWorkerMetaDb(env);
  const usageRecorder = createWorkerUsageRecorder(env);
  const stringEnv = backendStringEnv(env);
  const authSecret = resolveAuthSecret(stringEnv);
  // The API Worker owns only the MCP control plane: CRUD over servers, catalog
  // bindings, policies, and credentials. The data plane (streamable-HTTP
  // ingress, HTTP + OpenAPI egress, hosted tools, session snapshots and
  // rate limiting) lives in the separate `provon-mcp` Worker and is reached
  // over the PROVON_MCP service binding.
  const mcpStores = createMcpStores({ metaDb, credentialSecretKey: authSecret });
  const mcpConnectionPool = new CloudflareMcpConnectionPoolClient(env.PROVON_MCP);
  const mcpToolGateway = new CloudflareMcpToolGatewayClient(env.PROVON_MCP);
  const blobStore = resolveR2BlobStore(env);
  const gatewayClient = new CloudflareGatewayRuntimeClient(env.PROVON_GATEWAY_RUNTIME);
  const runtime = createApiHostAssembly({
    deploymentTarget: 'worker',
    accessContext: 'control',
    config,
    metaDb,
    metaSql,
    usageRecorder,
    adapters: createWorkerRuntimeAdapters(env, {
      telemetryBackend,
      otlpMaxPendingJobs: config.otlp.maxPendingJobs,
      gatewayUsageRuntimeState: gatewayClient,
    }),
    authSecret,
    mcpStores,
    mcpConnectionPool,
    mcpToolGateway,
    includeMcpProxy: false,
    // MCP is not exposed to users yet; the management surface is hidden too
    // even though stores are wired for the internal tool gateway.
    includeMcpManagement: false,
    authRateLimiter: new CloudflareAuthRateLimiter({
      identity: env.PROVON_AUTH_IDENTITY_RATE_LIMITER,
      client: env.PROVON_AUTH_CLIENT_RATE_LIMITER,
    }),
    ...(env.PROVON_SEND_EMAIL
      ? {
          authEmailDelivery: new CloudflareAuthEmailDelivery(
            env.PROVON_SEND_EMAIL,
            env.PROVON_EMAIL_FROM ?? 'noreply@provon.dev',
          ),
        }
      : {}),
    env: stringEnv,
    trustedBrowserOrigins: parseWorkbenchOrigins(env.PROVON_WORKBENCH_ORIGINS),
    modelInvoker: gatewayClient,
    gatewayExecutionClient: gatewayClient,
    gatewayConnectionTester: gatewayClient.testConnection.bind(gatewayClient),
    gatewayProviderRegistry: createDeploymentProviderRegistry({
      managedModels: managedProviderModelNames(env),
    }),
    appFactory: createWorkerDeployment,
    includeOtlp: false,
    conversationDiagnosticTaskDispatcher: new CloudflareConversationDiagnosticTasks(
      env.PROVON_DIAGNOSTICS_COORDINATOR,
    ),
    ...(blobStore ? { blobStore } : {}),
  });

  runtimeByEnv.set(env, runtime);
  return runtime;
}
