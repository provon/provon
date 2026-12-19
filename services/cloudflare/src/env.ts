/**
 * Per-worker binding contracts.
 *
 * Each deployable Worker declares exactly the bindings its `wrangler.*.toml`
 * provides, typed at the precision the runtime actually needs. There is no
 * separate hand-maintained raw-binding declaration file to keep in sync: an
 * earlier split between loose `.d.ts` bindings and a `RefineWorkerEnv` helper
 * that re-narrowed them let a renamed module hide behind `skipLibCheck` for as
 * long as it took someone to notice the container class was typed as `never`.
 */
import type { IngestDeadLetterJob, IngestJob } from '@provon/observability/ingest/queue';
import type { DiagnosticTask } from '@provon/api/diagnostics/tasks';
import type { CloudflareQueueBinding } from './platform/queues/queue-message.js';
import type {
  CloudflareTraceSummaryMaterializationDeadLetterRecord,
  CloudflareTraceSummaryMaterializationMessage,
} from './platform/queues/trace-summary-materialization-queue.js';
import type { GatewayTelemetryExhaustionRecord } from './platform/queues/gateway-telemetry-queue.js';
import type { CloudflareSendEmailBinding } from './platform/email/email-sender.js';
import type { CloudflareKvNamespaceBinding } from './platform/kv-cache.js';
import type { GatewayRuntimeBinding } from '@provon/api/gateway/runtime/internal-api';
import type { McpRuntimeBinding } from '@provon/api/mcp/runtime/internal-api';
import type { GatewayTelemetryQueueMessage } from '@provon/gateway/telemetry/queue';
import type { DiagnosticsCoordinatorNamespace } from './platform/diagnostic-tasks.js';
import type { McpRuntimeStateDurableObject } from './mcp/state/runtime-state-do.js';
import type { TelemetryWarehouseExecutorFetchBinding } from './telemetry/warehouse/executor.js';
import type { TelemetryWarehouseExecutorContainer } from './telemetry-warehouse/container.js';
import type {
  WorkerTelemetryPayloadRetentionMode,
  WorkerTelemetryQuerySource,
} from './config/worker-config.js';

/** Bindings shared by every Worker that authenticates callers or seals secrets. */
interface AuthBindings {
  PROVON_AUTH_SECRET: string;
}

interface OptionalEmailBindings {
  PROVON_SEND_EMAIL?: CloudflareSendEmailBinding;
  PROVON_EMAIL_FROM?: string;
}

interface OptionalOAuthBindings {
  AUTH_GOOGLE_CLIENT_ID?: string;
  AUTH_GOOGLE_CLIENT_SECRET?: string;
  AUTH_GITHUB_CLIENT_ID?: string;
  AUTH_GITHUB_CLIENT_SECRET?: string;
}

/** Basin SQL telemetry storage, shared by the API, telemetry pipeline and OTLP Workers. */
interface TelemetryQueryBindings {
  PROVON_TELEMETRY_BACKEND: 'cloudflare-basin-sql';
  PROVON_TELEMETRY_QUERY_SOURCE: WorkerTelemetryQuerySource;
  PROVON_TELEMETRY_PAYLOAD_RETENTION: WorkerTelemetryPayloadRetentionMode;
  PROVON_BASIN_SQL_ACCOUNT_ID: string;
  PROVON_BASIN_SQL_BUCKET: string;
  PROVON_BASIN_SQL_NAMESPACE: string;
  PROVON_BASIN_SQL_TOKEN: string;
  PROVON_BASIN_SQL_API_BASE_URL?: string;
  PROVON_TELEMETRY_TRACE_SUMMARIES_TABLE?: string;
  PROVON_TELEMETRY_WAREHOUSE_EXECUTOR: TelemetryWarehouseExecutorFetchBinding;
}

interface DataRetentionBindings {
  PROVON_DATA_RETENTION_INTERVAL_MS?: string;
  PROVON_DATA_RETENTION_BATCH_SIZE?: string;
  PROVON_DATA_RETENTION_DELETE_TIMEOUT_MS?: string;
  PROVON_DATA_RETENTION_MAX_RETRIES?: string;
  PROVON_DATA_RETENTION_DELETE_MAX_FILES?: string;
}

interface OtlpLimitBindings {
  PROVON_OTLP_MAX_BYTES?: string;
  PROVON_OTLP_MAX_BATCH_BYTES?: string;
  PROVON_OTLP_MAX_JOB_BYTES?: string;
  PROVON_OTLP_WORKER_BATCH_SIZE?: string;
  PROVON_OTLP_FLUSH_MAX_ROWS?: string;
  PROVON_OTLP_MAX_PENDING_JOBS?: string;
}

/** `provon-api` — the HTTP API over the metadata database and the Workbench origin. */
export interface ApiEnv
  extends AuthBindings, TelemetryQueryBindings, OptionalEmailBindings, OptionalOAuthBindings {
  PROVON_BLOB_BUCKET: R2Bucket;
  PROVON_META_DB: D1Database;
  PROVON_METERING_DB: D1Database;
  PROVON_AUTH_IDENTITY_RATE_LIMITER: RateLimit;
  PROVON_AUTH_CLIENT_RATE_LIMITER: RateLimit;
  PROVON_VERSION: string;
  PROVON_AUTH_ORIGIN: string;
  PROVON_AUTH_TRUST_HOST: string;
  PROVON_AUTH_COOKIE_DOMAIN: string;
  PROVON_WORKBENCH_ORIGINS: string;
  PROVON_APP_URL: string;
  PROVON_GATEWAY_RUNTIME: GatewayRuntimeBinding;
  PROVON_DIAGNOSTICS_COORDINATOR: DiagnosticsCoordinatorNamespace;
  /** MCP data-plane Worker (streamable-HTTP ingress, federation, tool gateway). */
  PROVON_MCP: McpRuntimeBinding;
  /**
   * Managed provider snapshot, read only for its public model names so the
   * Providers UI can list them. Vendor credentials are never bound here.
   */
  PROVON_PROVIDER_PROJECT_JSON?: string;
}

/** `provon-mcp` — the MCP data plane: ingress, federation, and runtime state. */
export interface McpEnv extends AuthBindings, TelemetryQueryBindings {
  /** Internal model review for configured tool-result protection. */
  PROVON_GATEWAY_RUNTIME?: GatewayRuntimeBinding;
  PROVON_META_DB: D1Database;
  PROVON_VERSION: string;
  /** Project-keyed DO backing MCP session snapshots + fixed-window rate limiting. */
  PROVON_MCP_RUNTIME_STATE: DurableObjectNamespace<McpRuntimeStateDurableObject>;
  /**
   * Comma-separated public origins this MCP ingress is served on (e.g.
   * `https://mcp.provon.dev`). Their hostnames are used for DNS-rebinding
   * protection; unset, only loopback hosts are admitted.
   */
  PROVON_MCP_PUBLIC_ORIGINS?: string;
  /**
   * Comma-separated browser origins (the Workbench) permitted to call this
   * MCP ingress cross-origin. Non-browser MCP clients send no Origin and are
   * unaffected.
   */
  PROVON_WORKBENCH_ORIGINS?: string;
}

/** `provon-gateway` — provider routing plus its usage/credit Durable Objects. */
export interface GatewayEnv extends AuthBindings {
  PROVON_GATEWAY_CACHE: CloudflareKvNamespaceBinding;
  PROVON_BLOB_BUCKET: R2Bucket;
  PROVON_META_DB: D1Database;
  PROVON_GATEWAY_TELEMETRY_QUEUE: CloudflareQueueBinding<GatewayTelemetryQueueMessage>;
  PROVON_VERSION: string;
  PROVON_GATEWAY_USAGE_STATE: DurableObjectNamespace;
  PROVON_GATEWAY_TARGET_STATE: DurableObjectNamespace;
  /**
   * Managed provider configuration. A project snapshot plus its vendor
   * credentials; unset means the managed provider is not served by this
   * deployment. A snapshot without credentials fails at startup.
   */
  PROVON_PROVIDER_PROJECT_JSON?: string;
  PROVON_PROVIDER_CREDENTIALS_JSON?: string;
}

/**
 * `provon-telemetry-pipeline` — consumers of `provon-ingest`,
 * `provon-gateway-telemetry` and `provon-telemetry-summary`, plus the downstream
 * analysis producer that dispatches diagnostic rule runs once trace summaries
 * become visible.
 */
export interface TelemetryPipelineEnv
  extends AuthBindings, TelemetryQueryBindings, OtlpLimitBindings {
  PROVON_METERING_DB: D1Database;
  PROVON_BLOB_BUCKET: R2Bucket;
  PROVON_META_DB: D1Database;
  PROVON_VERSION: string;
  PROVON_INGEST_QUEUE: CloudflareQueueBinding<IngestJob>;
  /** Optional deployed DLQ binding; absent falls back to the R2 exhaustion manifest sink. */
  PROVON_INGEST_DLQ?: CloudflareQueueBinding<IngestDeadLetterJob>;
  PROVON_TELEMETRY_SUMMARY_QUEUE: CloudflareQueueBinding<CloudflareTraceSummaryMaterializationMessage>;
  PROVON_TELEMETRY_SUMMARY_DLQ?: CloudflareQueueBinding<CloudflareTraceSummaryMaterializationDeadLetterRecord>;
  /** Optional deployed DLQ binding; absent falls back to the R2 exhaustion manifest sink. */
  PROVON_GATEWAY_TELEMETRY_DLQ?: CloudflareQueueBinding<GatewayTelemetryExhaustionRecord>;
  PROVON_DIAGNOSTICS_COORDINATOR: DiagnosticsCoordinatorNamespace;
  /**
   * Optional Gateway service binding used by inline post-materialization model
   * work (memory extraction). Absent deploys keep trace/diagnostic/guardrail
   * materialization without model calls; the memory recorder stays unwired.
   */
  PROVON_GATEWAY_RUNTIME?: GatewayRuntimeBinding;
  /** JSON mapping of consumer roles to deployment-owned physical queue names. */
  PROVON_TELEMETRY_QUEUE_NAMES?: string;
  PROVON_TELEMETRY_SUMMARY_MATERIALIZATION_BATCH_SIZE?: string;
  PROVON_TELEMETRY_SUMMARY_MATERIALIZATION_LOCK_MS?: string;
}

/**
 * `provon-diagnostics` — owns the `provon-diagnostics`
 * queue consumer/producer and the `DiagnosticsCoordinatorDurableObject`.
 */
export interface DiagnosticsEnv extends AuthBindings, TelemetryQueryBindings {
  PROVON_BLOB_BUCKET: R2Bucket;
  PROVON_META_DB: D1Database;
  PROVON_METERING_DB: D1Database;
  PROVON_VERSION: string;
  PROVON_DIAGNOSTICS_QUEUE: CloudflareQueueBinding<DiagnosticTask>;
  PROVON_DIAGNOSTICS_COORDINATOR: DiagnosticsCoordinatorNamespace;
  PROVON_GATEWAY_RUNTIME: GatewayRuntimeBinding;
}

/** `provon-maintenance` — six-hour maintenance dispatched by event.cron. */
export interface MaintenanceEnv
  extends AuthBindings, TelemetryQueryBindings, DataRetentionBindings {
  PROVON_BLOB_BUCKET: R2Bucket;
  PROVON_META_DB: D1Database;
  PROVON_METERING_DB: D1Database;
  PROVON_VERSION: string;
}

/** `provon-otel` — the OTLP ingest edge. */
export interface OtlpEnv extends AuthBindings, TelemetryQueryBindings, OtlpLimitBindings {
  PROVON_BLOB_BUCKET: R2Bucket;
  PROVON_META_DB: D1Database;
  PROVON_VERSION: string;
  PROVON_INGEST_QUEUE: CloudflareQueueBinding<IngestJob>;
  PROVON_INGEST_DLQ?: CloudflareQueueBinding<IngestDeadLetterJob>;
  PROVON_TELEMETRY_SUMMARY_QUEUE: CloudflareQueueBinding<CloudflareTraceSummaryMaterializationMessage>;
}

/**
 * `provon-telemetry-warehouse` — routes Iceberg mutations to container shards.
 *
 * Deliberately does not extend `AuthBindings`: this Worker is reachable only
 * over a service binding and authenticates to its container with
 * `PROVON_TELEMETRY_WAREHOUSE_EXECUTOR_TOKEN`, so it has no `PROVON_AUTH_SECRET`.
 */
export interface TelemetryWarehouseEnv {
  PROVON_BASIN_CATALOG_URI: string;
  PROVON_BASIN_CATALOG_WAREHOUSE: string;
  PROVON_BASIN_CATALOG_TOKEN: string;
  PROVON_R2_OBJECT_REGION: string;
  PROVON_R2_OBJECT_ENDPOINT: string;
  PROVON_TELEMETRY_WAREHOUSE_EXECUTOR_TOKEN?: string;
  PROVON_TELEMETRY_WAREHOUSE_APPEND_COALESCE_MS?: string;
  PROVON_TELEMETRY_WAREHOUSE_APPEND_COALESCE_MAX_ROWS?: string;
  PROVON_TELEMETRY_WAREHOUSE_APPEND_COALESCE_MAX_BYTES?: string;
  PROVON_TELEMETRY_WAREHOUSE_CACHE_MAX_TABLES?: string;
  PROVON_TELEMETRY_WAREHOUSE_EXECUTOR_CONTAINER: DurableObjectNamespace<TelemetryWarehouseExecutorContainer>;
}
