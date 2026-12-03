import type { TelemetryQueryExecutionOptions } from '@provon/telemetry-store/sql/query-executor';
import type {
  IcebergRetentionDeleteRequest,
  IcebergRetentionDeleteResult,
} from '@provon/telemetry-store/retention/iceberg-retention';
import {
  TELEMETRY_WAREHOUSE_ORGANIZATION_ID_HEADER,
  finiteNumber,
  normalizeTelemetryWarehouseAppendResult,
  normalizeTelemetryWarehouseMaintenanceStats,
  type TelemetryWarehouseAppendRequest,
  type TelemetryWarehouseAppendResult,
  type TelemetryWarehouseExecutor,
} from '@provon/telemetry-store/warehouse';
import { telemetryOrgNamespace } from '@provon/telemetry-store/schema/org-tables';

export interface TelemetryWarehouseExecutorFetchBinding {
  fetch(request: Request): Promise<Response>;
}

export interface WorkerTelemetryWarehouseExecutorBindings {
  PROVON_TELEMETRY_WAREHOUSE_EXECUTOR?: TelemetryWarehouseExecutorFetchBinding;
}

export interface WorkerTelemetryWarehouseExecutorOptions {
  readonly onAppendCommitted?: (
    request: TelemetryWarehouseAppendRequest,
    result: TelemetryWarehouseAppendResult,
  ) => Promise<void>;
}

const SERVICE_BINDING_URL = 'https://provon-telemetry-warehouse';
const MAX_ERROR_BODY_BYTES = 4 * 1024;
/**
 * Warehouse appends are idempotent by source range, so a fast retry is safe.
 * Only a quickly rejected attempt is retried: a slow failed attempt has already
 * exhausted the executor's internal retries, and retrying it in-request would
 * double the stall. The ingest queue remains the durable retry path.
 */
const APPEND_ATTEMPTS = 2;
const APPEND_QUICK_FAILURE_MS = 5_000;
const APPEND_RETRY_DELAY_MS = 250;

export function createWorkerTelemetryWarehouseExecutor(
  env: WorkerTelemetryWarehouseExecutorBindings,
  options: WorkerTelemetryWarehouseExecutorOptions = {},
): TelemetryWarehouseExecutor | undefined {
  if (!env.PROVON_TELEMETRY_WAREHOUSE_EXECUTOR) return undefined;
  return new WorkerTelemetryWarehouseExecutor({
    fetchImpl: (input, init) =>
      env.PROVON_TELEMETRY_WAREHOUSE_EXECUTOR!.fetch(new Request(input, init)),
    url: SERVICE_BINDING_URL,
    ...(options.onAppendCommitted ? { onAppendCommitted: options.onAppendCommitted } : {}),
  });
}

class WorkerTelemetryWarehouseExecutor implements TelemetryWarehouseExecutor {
  constructor(
    private readonly opts: {
      fetchImpl: typeof fetch;
      url: string;
      onAppendCommitted?: WorkerTelemetryWarehouseExecutorOptions['onAppendCommitted'];
    },
  ) {}

  async appendRows(
    request: TelemetryWarehouseAppendRequest,
  ): Promise<TelemetryWarehouseAppendResult> {
    // The container validates the routed-namespace header against the mutation
    // payload and only accepts legal Iceberg identifiers; resolve through the
    // shared org-id -> namespace contract on both the header and body before the
    // request leaves this service. Already-legal ids are returned unchanged.
    // onAppendCommitted keeps the original raw request for provenance tracking.
    const organizationId = telemetryOrgNamespace(request.organizationId);
    const body = JSON.stringify({ ...request, organizationId });
    let lastError: Error | undefined;
    const startedAt = Date.now();
    for (let attempt = 1; attempt <= APPEND_ATTEMPTS; attempt += 1) {
      if (attempt > 1) await appendRetryDelay();
      let response: Response;
      try {
        response = await this.opts.fetchImpl(`${this.opts.url}/append`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            [TELEMETRY_WAREHOUSE_ORGANIZATION_ID_HEADER]: organizationId,
          },
          body,
        });
      } catch (error) {
        lastError = new Error(`Telemetry warehouse append request failed: ${errorMessage(error)}`);
        if (attempt < APPEND_ATTEMPTS && Date.now() - startedAt < APPEND_QUICK_FAILURE_MS) continue;
        throw lastError;
      }
      if (!response.ok) {
        const errorBody = await readResponseTextWithLimit(response, MAX_ERROR_BODY_BYTES);
        const failure = new Error(
          `Telemetry warehouse append failed: ${response.status} ${errorBody.text}${
            errorBody.truncated ? '... [truncated]' : ''
          }`,
        );
        if (
          attempt >= APPEND_ATTEMPTS ||
          response.status < 500 ||
          Date.now() - startedAt >= APPEND_QUICK_FAILURE_MS
        )
          throw failure;
        lastError = failure;
        continue;
      }
      const payload = await response.json().catch((error: unknown) => {
        throw new Error(`Telemetry warehouse append returned invalid JSON: ${errorMessage(error)}`);
      });
      const result = normalizeTelemetryWarehouseAppendResult(payload);
      await this.opts.onAppendCommitted?.(request, result);
      return result;
    }
    throw lastError ?? new Error('Telemetry warehouse append failed');
  }

  async executeRetentionDelete(
    request: IcebergRetentionDeleteRequest,
    options?: TelemetryQueryExecutionOptions,
  ): Promise<IcebergRetentionDeleteResult> {
    const response = await this.opts.fetchImpl(`${this.opts.url}/retention/delete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(request),
      signal: options?.signal,
    });
    if (!response.ok) {
      const body = await readResponseTextWithLimit(response, MAX_ERROR_BODY_BYTES);
      throw new Error(
        `Telemetry warehouse retention delete failed: ${response.status} ${body.text}${
          body.truncated ? '... [truncated]' : ''
        }`,
      );
    }
    const payload = await response.json().catch((error: unknown) => {
      throw new Error(
        `Telemetry warehouse retention delete returned invalid JSON: ${errorMessage(error)}`,
      );
    });
    if (!payload || typeof payload !== 'object') return { rowsAffected: 0 };
    const record = payload as Record<string, unknown>;
    return {
      rowsAffected: finiteNumber(record.rowsAffected ?? record.rowsDeleted) ?? 0,
      ...normalizeTelemetryWarehouseMaintenanceStats(record.maintenance),
    };
  }
}

async function readResponseTextWithLimit(
  response: Response,
  maxBytes: number,
): Promise<{ text: string; truncated: boolean }> {
  if (!response.body) return { text: '', truncated: false };

  const reader = response.body.getReader();
  const bytes = new Uint8Array(maxBytes);
  let byteLength = 0;
  let truncated = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const remaining = maxBytes - byteLength;
      if (value.byteLength > remaining) {
        if (remaining > 0) bytes.set(value.subarray(0, remaining), byteLength);
        byteLength = maxBytes;
        truncated = true;
        await reader.cancel('Telemetry warehouse error body limit reached');
        break;
      }
      bytes.set(value, byteLength);
      byteLength += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  return {
    text: new TextDecoder().decode(bytes.subarray(0, byteLength)),
    truncated,
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function appendRetryDelay(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, APPEND_RETRY_DELAY_MS));
}
