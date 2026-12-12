import { createApiHostAssembly, type ApiHostAssembly } from '@provon/api/host/assembly';
import { createWorkerDeployment } from '@provon/api/deployments/worker';
import { parseWorkbenchOrigins } from '@provon/api/auth/workbench-origins';
import {
  managedProviderModelNames,
  type ManagedProviderEnv,
} from '@provon/api/gateway/runtime/managed-provider';
import type { DiagnosisCreditsGate } from '@provon/api/diagnostics/diagnostic-rule-service';
import type {
  OperationPolicy,
  WorkspaceLifecycleHooks,
} from '@provon/api/session/operation-policy';
import type { GatewayModelUsageHook } from '@provon/gateway/usage/types';
import type { GatewayRuntimeBinding } from '@provon/api/gateway/runtime/internal-api';
import { createDeploymentProviderRegistry } from '@provon/gateway/providers/registry';
import { createMcpStores } from '@provon/api/mcp/mcp-stores';
import type { McpRuntimeBinding } from '@provon/api/mcp/runtime/internal-api';
import {
  CloudflareMcpConnectionPoolClient,
  CloudflareMcpToolGatewayClient,
} from './mcp/runtime-client.js';
import type { TelemetryQueryExecutor } from '@provon/telemetry-store/sql/query-executor';
import type { TelemetryWarehouseExecutor } from '@provon/telemetry-store/warehouse';
import { WarehouseUsageRecorder } from '@provon/api/bindings/warehouse-usage-recorder';
import { createWorkerTelemetryWarehouseExecutor } from '../telemetry/warehouse/executor.js';
import { WorkerUsageFactSink } from '../telemetry/warehouse/usage-sink.js';
import type { CloudflareQueueBinding } from './queues/queue-message.js';
import type { IngestDeadLetterJob, IngestJob } from '@provon/observability/ingest/queue';
import type { CloudflareTraceSummaryMaterializationMessage } from './queues/trace-summary-materialization-queue.js';
import { createD1SqlExecutor } from './d1/sql-executor.js';
import { createWorkerMetaDb } from './d1/meta-db.js';
import { createWorkerMeteringDb } from './d1/metering-db.js';
import { D1MeteredUsageLedger } from '@provon/metering-store/usage/d1-metered-usage-ledger';
import { createWorkerRuntimeAdapters } from './runtime-adapters.js';
import { CloudflareGatewayRuntimeClient } from './gateway-client.js';
import {
  CloudflareConversationDiagnosticTasks,
  type DiagnosticsCoordinatorNamespace,
} from './diagnostic-tasks.js';
import { CloudflareAuthRateLimiter } from './auth/rate-limiter.js';
import {
  CloudflareAuthEmailDelivery,
  type CloudflareSendEmailBinding,
} from './email/email-sender.js';
import type { AuthRateLimiter } from '@provon/api/auth/rate-limit';
import type { AuthEmailDeliveryAdapter } from '@provon/auth/email-tokens/delivery';

export type { DiagnosticsCoordinatorNamespace };
export { createWorkerMetaDb } from './d1/meta-db.js';
export { createD1SqlExecutor } from './d1/sql-executor.js';
export { createWorkerMeteringDb } from './d1/metering-db.js';
export { D1MeteredUsageLedger } from '@provon/metering-store/usage/d1-metered-usage-ledger';
export { createWorkerBasinSqlExecutor } from '../telemetry/query/basin-sql-executor.js';
export {
  createWorkerBasinTelemetryUsageQueryService,
  createWorkerTelemetryUsageQueryService,
} from '../telemetry/query/usage-query-factory.js';
export { createWorkerAuthResolver } from './runtime-adapters.js';
import { resolveR2BlobStore, type R2BucketBinding } from './r2/blob-store.js';
import { backendStringEnv, resolveAuthSecret } from './auth/auth-secret.js';
import type { BasinSqlTelemetryConfig } from '../config/worker-config.js';

/**
 * Minimal binding surface consumed by the neutral API host factory. Every
 * binding that would change deployment topology (queue, MCP data plane, blob
 * bucket, Gateway service binding) remains optional here; assembly fails closed
 * only for the metadata, metering, telemetry and diagnosis controls the host
 * requires at startup.
 */
export interface CloudflareApiHostRuntimeEnv extends ManagedProviderEnv {
  readonly PROVON_META_DB?: D1Database;
  readonly PROVON_METERING_DB?: D1Database;
  readonly PROVON_BLOB_BUCKET?: unknown;
  readonly PROVON_GATEWAY_RUNTIME?: GatewayRuntimeBinding;
  readonly PROVON_DIAGNOSTICS_COORDINATOR?: DiagnosticsCoordinatorNamespace;
  readonly PROVON_MCP?: McpRuntimeBinding;
  readonly PROVON_INGEST_QUEUE?: unknown;
  readonly PROVON_INGEST_DLQ?: unknown;
  readonly PROVON_TELEMETRY_SUMMARY_QUEUE?: unknown;
  readonly PROVON_TELEMETRY_WAREHOUSE_EXECUTOR?: { fetch(request: Request): Promise<Response> };
  readonly PROVON_AUTH_SECRET?: string;
  readonly PROVON_VERSION?: string;
  readonly PROVON_WORKBENCH_ORIGINS?: string;
  readonly PROVON_TELEMETRY_BACKEND?: string;
  readonly PROVON_TELEMETRY_QUERY_SOURCE?: string;
  readonly PROVON_TELEMETRY_PAYLOAD_RETENTION?: string;
  readonly PROVON_BASIN_SQL_ACCOUNT_ID?: string;
  readonly PROVON_BASIN_SQL_BUCKET?: string;
  readonly PROVON_BASIN_SQL_NAMESPACE?: string;
  readonly PROVON_BASIN_SQL_TOKEN?: string;
  readonly PROVON_BASIN_SQL_API_BASE_URL?: string;
  // Authentication protection bindings. Optional here so community self-host
  // and unit-test compositions keep assembling; production compositions enable
  // the required-auth guard below.
  readonly PROVON_AUTH_IDENTITY_RATE_LIMITER?: RateLimit;
  readonly PROVON_AUTH_CLIENT_RATE_LIMITER?: RateLimit;
  readonly PROVON_SEND_EMAIL?: CloudflareSendEmailBinding;
  readonly PROVON_EMAIL_FROM?: string;
  readonly PROVON_AUTH_EMAIL_WEBHOOK_URL?: string;
}

export interface CloudflareApiHostRuntimeOptions {
  readonly diagnosisCreditsGate?: DiagnosisCreditsGate;
  /**
   * Neutral create-operation policy forwarded to the public host resources.
   * Absent keeps the community allow-all default; the SaaS composition injects
   * its commercial capacity policy here.
   */
  readonly operationPolicy?: OperationPolicy;
  /**
   * Neutral post-create lifecycle hooks (idempotent bootstrap) forwarded to the
   * public workspace routes and initialization service.
   */
  readonly workspaceLifecycleHooks?: WorkspaceLifecycleHooks;
  readonly gatewayUsageHook?: GatewayModelUsageHook;
  /** Explicit authentication rate limiter; overrides binding construction. */
  readonly authRateLimiter?: AuthRateLimiter;
  /** Explicit authentication email delivery; overrides the PROVON_SEND_EMAIL binding. */
  readonly authEmailDelivery?: AuthEmailDeliveryAdapter;
  /**
   * Require both RateLimit bindings and a real email channel (PROVON_SEND_EMAIL or
   * PROVON_AUTH_EMAIL_WEBHOOK_URL) before assembly. Absent keeps the community
   * self-host and unit-test compositions usable without those bindings; the
   * SaaS production composition sets this true and fails loudly on a partial
   * auth configuration instead of serving an unprotected host.
   */
  readonly requireAuthBindings?: boolean;
  readonly telemetryBackend?: BasinSqlTelemetryConfig;
  readonly telemetryReadExecutor?: TelemetryQueryExecutor;
  readonly telemetryWriteExecutor?: TelemetryWarehouseExecutor;
  /**
   * Keep control-plane service bindings required in production. Tests may pass
   * `false` only when exercising metadata assembly without a service binding;
   * the diagnosis dispatcher and Gateway client then remain unavailable rather
   * than being represented by empty objects.
   */
  readonly requireControlBindings?: boolean;
}

interface ResolvedTelemetryBackend {
  readonly config: BasinSqlTelemetryConfig;
  readonly bindings: Record<string, unknown>;
}

/**
 * Construction-time Cloudflare host configuration problem (missing/invalid
 * bindings). Host entrypoints project this as 503; it must not be treated as a
 * healthy assembly or as a runtime request error.
 */
export class CloudflareApiHostConfigurationError extends Error {
  readonly httpStatus = 503;

  constructor(message: string) {
    super(message);
    this.name = 'CloudflareApiHostConfigurationError';
  }
}

function requiredBinding(name: string): never {
  throw new CloudflareApiHostConfigurationError(
    `Provon API host configuration is invalid: Missing required binding: ${name}`,
  );
}

function resolveTelemetryBackend(
  env: CloudflareApiHostRuntimeEnv,
  override?: BasinSqlTelemetryConfig,
): ResolvedTelemetryBackend {
  if (override) {
    return { config: override, bindings: { PROVON_TELEMETRY_BACKEND: 'cloudflare-basin-sql' } };
  }
  const accountId = env.PROVON_BASIN_SQL_ACCOUNT_ID?.trim();
  const bucketName = env.PROVON_BASIN_SQL_BUCKET?.trim();
  const apiToken = env.PROVON_BASIN_SQL_TOKEN?.trim();
  if (!accountId || !bucketName || !apiToken) {
    requiredBinding('PROVON_BASIN_SQL_ACCOUNT_ID/PROVON_BASIN_SQL_BUCKET/PROVON_BASIN_SQL_TOKEN');
  }
  const apiBaseUrl = env.PROVON_BASIN_SQL_API_BASE_URL?.trim();
  return {
    config: {
      kind: 'cloudflare-basin-sql',
      accountId,
      bucketName,
      namespace: env.PROVON_BASIN_SQL_NAMESPACE?.trim() || 'default',
      apiToken,
      ...(apiBaseUrl ? { apiBaseUrl } : {}),
      spansTable: 'spans',
      logsTable: 'logs',
      metricsTable: 'metrics',
    },
    bindings: {
      PROVON_TELEMETRY_BACKEND: 'cloudflare-basin-sql',
      PROVON_TELEMETRY_QUERY_SOURCE: env.PROVON_TELEMETRY_QUERY_SOURCE,
      PROVON_TELEMETRY_PAYLOAD_RETENTION: env.PROVON_TELEMETRY_PAYLOAD_RETENTION,
    },
  };
}

/**
 * Neutral Cloudflare API host assembly. It wires the public metadata D1, the
 * public metering D1/usage ledger, real observability dependencies, the Gateway
 * runtime client and the diagnosis coordinator when those bindings are present.
 * Commercial composition layers wallet gates and billing routes on top of the
 * returned host; this factory never creates commercial tables or plans.
 */
export function createCloudflareApiHostRuntime(
  env: CloudflareApiHostRuntimeEnv,
  options: CloudflareApiHostRuntimeOptions = {},
): ApiHostAssembly {
  const stringEnv = backendStringEnv(env);
  const authSecret = resolveAuthSecret(stringEnv);
  const telemetry = resolveTelemetryBackend(env, options.telemetryBackend);
  const requireControlBindings = options.requireControlBindings ?? true;

  if (!env.PROVON_META_DB) requiredBinding('PROVON_META_DB');
  if (!env.PROVON_METERING_DB) requiredBinding('PROVON_METERING_DB');

  const metaSql = createD1SqlExecutor(env.PROVON_META_DB);
  const metaDb = createWorkerMetaDb({ PROVON_META_DB: env.PROVON_META_DB });
  const warehouseExecutor =
    options.telemetryWriteExecutor ??
    createWorkerTelemetryWarehouseExecutor(
      env as Parameters<typeof createWorkerTelemetryWarehouseExecutor>[0],
    );
  // The aggregate read ledger only needs the metering D1, so it is always
  // available; the recorder additionally requires the raw warehouse binding.
  const aggregateLedger = new D1MeteredUsageLedger(createWorkerMeteringDb(env));
  const usageRecorder = warehouseExecutor
    ? new WarehouseUsageRecorder(aggregateLedger, new WorkerUsageFactSink(warehouseExecutor))
    : undefined;

  const gatewayClient = env.PROVON_GATEWAY_RUNTIME
    ? new CloudflareGatewayRuntimeClient(env.PROVON_GATEWAY_RUNTIME)
    : requireControlBindings
      ? requiredBinding('PROVON_GATEWAY_RUNTIME')
      : undefined;
  const diagnosisDispatcher = env.PROVON_DIAGNOSTICS_COORDINATOR
    ? new CloudflareConversationDiagnosticTasks(env.PROVON_DIAGNOSTICS_COORDINATOR)
    : requireControlBindings
      ? requiredBinding('PROVON_DIAGNOSTICS_COORDINATOR')
      : undefined;
  const hasTelemetryWriteExecutor =
    Boolean(env.PROVON_TELEMETRY_WAREHOUSE_EXECUTOR) || Boolean(options.telemetryWriteExecutor);
  if (requireControlBindings && !hasTelemetryWriteExecutor) {
    requiredBinding('PROVON_TELEMETRY_WAREHOUSE_EXECUTOR');
  }
  const mcpStores = env.PROVON_MCP
    ? createMcpStores({ metaDb, credentialSecretKey: authSecret })
    : undefined;
  const blobStore = resolveR2BlobStore({
    PROVON_BLOB_BUCKET: env.PROVON_BLOB_BUCKET as R2BucketBinding | undefined,
  });

  const requireAuthBindings = options.requireAuthBindings ?? false;
  const authRateLimiter =
    options.authRateLimiter ??
    (env.PROVON_AUTH_IDENTITY_RATE_LIMITER && env.PROVON_AUTH_CLIENT_RATE_LIMITER
      ? new CloudflareAuthRateLimiter({
          identity: env.PROVON_AUTH_IDENTITY_RATE_LIMITER,
          client: env.PROVON_AUTH_CLIENT_RATE_LIMITER,
        })
      : undefined);
  const authEmailDelivery =
    options.authEmailDelivery ??
    (env.PROVON_SEND_EMAIL
      ? new CloudflareAuthEmailDelivery(
          env.PROVON_SEND_EMAIL,
          env.PROVON_EMAIL_FROM?.trim() || 'noreply@provon.dev',
        )
      : undefined);
  const hasAuthEmailChannel =
    Boolean(env.PROVON_SEND_EMAIL) || Boolean(env.PROVON_AUTH_EMAIL_WEBHOOK_URL?.trim());
  if (requireAuthBindings) {
    if (!authRateLimiter)
      requiredBinding('PROVON_AUTH_IDENTITY_RATE_LIMITER/PROVON_AUTH_CLIENT_RATE_LIMITER');
    if (!hasAuthEmailChannel) requiredBinding('PROVON_SEND_EMAIL or PROVON_AUTH_EMAIL_WEBHOOK_URL');
  }

  const queueBindings = {
    PROVON_INGEST_QUEUE: env.PROVON_INGEST_QUEUE as CloudflareQueueBinding<IngestJob> | undefined,
    PROVON_INGEST_DLQ: env.PROVON_INGEST_DLQ as
      | CloudflareQueueBinding<IngestDeadLetterJob>
      | undefined,
    PROVON_TELEMETRY_SUMMARY_QUEUE: env.PROVON_TELEMETRY_SUMMARY_QUEUE as
      | CloudflareQueueBinding<CloudflareTraceSummaryMaterializationMessage>
      | undefined,
  };

  const adapters = createWorkerRuntimeAdapters(
    {
      ...stringEnv,
      ...telemetry.bindings,
      PROVON_META_DB: env.PROVON_META_DB,
      PROVON_METERING_DB: env.PROVON_METERING_DB,
      ...queueBindings,
      PROVON_TELEMETRY_WAREHOUSE_EXECUTOR: env.PROVON_TELEMETRY_WAREHOUSE_EXECUTOR,
    },
    {
      telemetryBackend: telemetry.config,
      enableTraceSummaryMaterializationQueue: Boolean(env.PROVON_TELEMETRY_SUMMARY_QUEUE),
      ...(gatewayClient ? { gatewayUsageRuntimeState: gatewayClient } : {}),
      ...(options.gatewayUsageHook ? { gatewayModelUsageHook: options.gatewayUsageHook } : {}),
      ...(options.telemetryReadExecutor
        ? { telemetryReadExecutor: options.telemetryReadExecutor }
        : {}),
      ...(options.telemetryWriteExecutor
        ? { telemetryWriteExecutor: options.telemetryWriteExecutor }
        : {}),
    },
  );

  return createApiHostAssembly({
    deploymentTarget: 'worker',
    accessContext: 'control',
    config: {
      version: env.PROVON_VERSION?.trim() || '0.0.1',
      otlp: { maxBodyBytes: 1_000_000 },
    },
    metaDb,
    metaSql,
    ...(usageRecorder ? { usageRecorder } : {}),
    usageLedger: aggregateLedger,
    adapters,
    appFactory: createWorkerDeployment,
    authSecret,
    env: stringEnv,
    trustedBrowserOrigins: parseWorkbenchOrigins(env.PROVON_WORKBENCH_ORIGINS),
    ...(authRateLimiter ? { authRateLimiter } : {}),
    ...(authEmailDelivery ? { authEmailDelivery } : {}),
    ...(gatewayClient
      ? {
          modelInvoker: gatewayClient,
          gatewayExecutionClient: gatewayClient,
          gatewayConnectionTester: gatewayClient.testConnection.bind(gatewayClient),
        }
      : {}),
    gatewayProviderRegistry: createDeploymentProviderRegistry({
      managedModels: managedProviderModelNames(env),
    }),
    ...(diagnosisDispatcher ? { conversationDiagnosticTaskDispatcher: diagnosisDispatcher } : {}),
    ...(blobStore ? { blobStore } : {}),
    // OTLP ingest and MCP data plane are separate Cloudflare Workers. The API
    // Worker must not mount their route modules; the worker deployment factory
    // rejects unsupported modules at construction time.
    includeOtlp: false,
    includeMcpProxy: false,
    includeMcpManagement: false,
    ...(mcpStores && env.PROVON_MCP
      ? {
          mcpStores,
          mcpConnectionPool: new CloudflareMcpConnectionPoolClient(env.PROVON_MCP),
          mcpToolGateway: new CloudflareMcpToolGatewayClient(env.PROVON_MCP),
        }
      : {}),
    ...(options.diagnosisCreditsGate ? { diagnosisCreditsGate: options.diagnosisCreditsGate } : {}),
    ...(options.operationPolicy ? { operationPolicy: options.operationPolicy } : {}),
    ...(options.workspaceLifecycleHooks
      ? { workspaceLifecycleHooks: options.workspaceLifecycleHooks }
      : {}),
  });
}
