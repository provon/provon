import { Container } from '@cloudflare/containers';
import { env as workerEnv } from 'cloudflare:workers';
import type { StopParams } from '@cloudflare/containers';
import type { TelemetryWarehouseEnv } from '../env.js';

/**
 * Bindings forwarded to the executor container process.
 *
 * `required` entries are always passed, defaulting to an empty string so the
 * container reports its own configuration error rather than inheriting a stale
 * value; `optional` entries are omitted entirely when unset so the container's
 * own defaults apply.
 */
const REQUIRED_CONTAINER_BINDINGS = [
  'PROVON_BASIN_CATALOG_URI',
  'PROVON_BASIN_CATALOG_WAREHOUSE',
  'PROVON_BASIN_CATALOG_TOKEN',
] as const satisfies readonly (keyof TelemetryWarehouseEnv)[];

// The Basin Catalog vends short-lived S3 credentials from the catalog token;
// forwarding static R2 S3 keys would override that path and go stale. Only
// endpoint/region facts and tuning knobs are configurable here.
const OPTIONAL_CONTAINER_BINDINGS = [
  'PROVON_R2_OBJECT_ENDPOINT',
  'PROVON_TELEMETRY_WAREHOUSE_EXECUTOR_TOKEN',
  'PROVON_TELEMETRY_WAREHOUSE_APPEND_COALESCE_MS',
  'PROVON_TELEMETRY_WAREHOUSE_APPEND_COALESCE_MAX_ROWS',
  'PROVON_TELEMETRY_WAREHOUSE_APPEND_COALESCE_MAX_BYTES',
  'PROVON_TELEMETRY_WAREHOUSE_CACHE_MAX_TABLES',
] as const satisfies readonly (keyof TelemetryWarehouseEnv)[];

const DEFAULT_R2_OBJECT_REGION = 'auto';

export class TelemetryWarehouseExecutorContainer extends Container<TelemetryWarehouseEnv> {
  override defaultPort = 8080;
  override sleepAfter = '1m';
  override enableInternet = true;
  override envVars = containerEnvVars();

  override onStart(): void {
    console.info('[telemetry-warehouse] executor container started');
  }

  override onStop(params: StopParams): void {
    console.info('[telemetry-warehouse] executor container stopped', params);
  }

  override onError(error: unknown): unknown {
    console.error('[telemetry-warehouse] executor container error', {
      error: error instanceof Error ? error.message : String(error),
    });
    return error;
  }
}

export function containerEnvVars(
  source: Partial<TelemetryWarehouseEnv> = workerEnv as Partial<TelemetryWarehouseEnv>,
): Record<string, string> {
  const vars: Record<string, string> = {
    PROVON_R2_OBJECT_REGION:
      optionalString(source.PROVON_R2_OBJECT_REGION) ?? DEFAULT_R2_OBJECT_REGION,
  };
  for (const name of REQUIRED_CONTAINER_BINDINGS) {
    vars[name] = optionalString(source[name]) ?? '';
  }
  for (const name of OPTIONAL_CONTAINER_BINDINGS) {
    const value = optionalString(source[name]);
    if (value !== undefined) vars[name] = value;
  }
  return vars;
}

function optionalString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}
