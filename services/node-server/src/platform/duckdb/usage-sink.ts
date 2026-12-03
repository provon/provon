import { DuckDBUsageFactStore } from '@provon/telemetry-store/usage/duckdb-usage-fact-store';
import type {
  UsageFactAppendInput,
  UsageFactSink,
} from '@provon/telemetry-store/usage/usage-fact-sink';
import { DEFAULT_USAGE_FACTS_TABLE } from '@provon/telemetry-store/schema/table-names';
import type { TelemetryDbConfig } from '@provon/telemetry-store/config';
import { resolveTenantTelemetryDbConfig } from '@provon/telemetry-store/tenant/tenant-telemetry';
import type { DuckDBConnectionManager } from './connections.js';
import { createSchemaInitializedDuckDBExecutor } from './schema.js';

interface TenantSink {
  sink: DuckDBUsageFactStore;
  close(): void;
}

/**
 * Routes raw usage facts to the organization's DuckDB telemetry database
 * (shared file or per-tenant file), mirroring the tenant routing used by the
 * span/log/metric stores.
 */
export function createTenantUsageFactSink(
  baseConfig: TelemetryDbConfig,
  connections: DuckDBConnectionManager,
): UsageFactSink & { close(): void } {
  const sinks = new Map<string, TenantSink>();

  async function tenantSink(organizationId: string): Promise<TenantSink> {
    const existing = sinks.get(organizationId);
    if (existing) return existing;
    const tenantConfig = await resolveTenantTelemetryDbConfig(baseConfig, organizationId);
    const connection = connections.createExecutor({ localPath: tenantConfig.localPath });
    const executor = createSchemaInitializedDuckDBExecutor(connection);
    const sink = new DuckDBUsageFactStore({
      executor,
      usageFactsTable:
        (tenantConfig as { usageFactsTable?: string }).usageFactsTable ?? DEFAULT_USAGE_FACTS_TABLE,
    });
    const entry: TenantSink = {
      sink,
      close: () => connections.closeExecutor(connection),
    };
    sinks.set(organizationId, entry);
    return entry;
  }

  return {
    async appendUsageFacts(input: UsageFactAppendInput): Promise<void> {
      const tenant = await tenantSink(input.organizationId);
      await tenant.sink.appendUsageFacts(input);
    },
    close(): void {
      for (const entry of sinks.values()) entry.close();
      sinks.clear();
    },
  };
}
