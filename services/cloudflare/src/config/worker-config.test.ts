import { describe, expect, it } from 'vitest';
import { loadWorkerConfigFromBindings } from './worker-config.js';
import {
  DEFAULT_OTLP_CLEANUP_INTERVAL_MS,
  DEFAULT_OTLP_CLEANUP_OLDER_THAN_MS,
  DEFAULT_OTLP_WORKER_INTERVAL_MS,
} from '@provon/api/observability/runtime-options';
import { DEFAULT_DATA_RETENTION_INTERVAL_MS } from '@provon/observability/data-retention';
import wranglerApiExampleSource from '../../wrangler.api.example.toml?raw';
import wranglerTelemetryPipelineExampleSource from '../../wrangler.telemetry-pipeline.example.toml?raw';
import wranglerDiagnosticsExampleSource from '../../wrangler.diagnostics.example.toml?raw';
import wranglerOtelExampleSource from '../../wrangler.otel.example.toml?raw';
import wranglerTelemetryWarehouseExampleSource from '../../wrangler.telemetry-warehouse.example.toml?raw';
import { TELEMETRY_WAREHOUSE_EXECUTOR_SHARD_COUNT } from '../telemetry-warehouse/sharding.js';

const baseBindings = {
  PROVON_META_DB: {},
  PROVON_AUTH_SECRET: 'auth-secret',
};

describe('loadWorkerConfigFromBindings', () => {
  it('loads Cloudflare Basin SQL as the worker telemetry backend', () => {
    const config = loadWorkerConfigFromBindings({
      ...baseBindings,
      PROVON_TELEMETRY_BACKEND: 'cloudflare-basin-sql',
      PROVON_BASIN_SQL_ACCOUNT_ID: 'account_1',
      PROVON_BASIN_SQL_BUCKET: 'telemetry-bucket',
      PROVON_BASIN_SQL_NAMESPACE: 'provon',
      PROVON_BASIN_SQL_TOKEN: 'secret-token',
      PROVON_OTLP_MAX_BATCH_BYTES: '2048',
      PROVON_OTLP_MAX_JOB_BYTES: '1024',
    });

    expect(config.telemetryBackend).toEqual({
      kind: 'cloudflare-basin-sql',
      accountId: 'account_1',
      bucketName: 'telemetry-bucket',
      namespace: 'provon',
      apiToken: 'secret-token',
      spansTable: 'spans',
      logsTable: 'logs',
      metricsTable: 'metrics',
    });
    expect(config.otlp.maxBatchBytes).toBe(2048);
    expect(config.otlp.maxJobBytes).toBe(1024);
  });

  it('requires the explicit Cloudflare Basin SQL worker backend', () => {
    expect(() =>
      loadWorkerConfigFromBindings({
        ...baseBindings,
        PROVON_BASIN_SQL_ACCOUNT_ID: 'account_1',
        PROVON_BASIN_SQL_BUCKET: 'telemetry-bucket',
        PROVON_BASIN_SQL_TOKEN: 'secret-token',
      }),
    ).toThrow('Missing required config: PROVON_TELEMETRY_BACKEND');
  });

  it('rejects telemetry backend aliases for worker deployments', () => {
    expect(() =>
      loadWorkerConfigFromBindings({
        ...baseBindings,
        PROVON_TELEMETRY_BACKEND: 'basin-sql',
        PROVON_BASIN_SQL_ACCOUNT_ID: 'account_1',
        PROVON_BASIN_SQL_BUCKET: 'telemetry-bucket',
        PROVON_BASIN_SQL_TOKEN: 'secret-token',
      }),
    ).toThrow("PROVON_TELEMETRY_BACKEND must be 'cloudflare-basin-sql'");
  });

  it('rejects invalid Worker telemetry read-model and payload-retention values', () => {
    expect(() =>
      loadWorkerConfigFromBindings({
        ...baseBindings,
        PROVON_TELEMETRY_BACKEND: 'cloudflare-basin-sql',
        PROVON_BASIN_SQL_ACCOUNT_ID: 'account_1',
        PROVON_BASIN_SQL_BUCKET: 'telemetry-bucket',
        PROVON_BASIN_SQL_NAMESPACE: 'provon',
        PROVON_BASIN_SQL_TOKEN: 'secret-token',
        PROVON_TELEMETRY_QUERY_SOURCE: 'spans',
        PROVON_TELEMETRY_PAYLOAD_RETENTION: 'none',
      }),
    ).toThrow(
      /Invalid PROVON_TELEMETRY_QUERY_SOURCE[\s\S]*Invalid PROVON_TELEMETRY_PAYLOAD_RETENTION/,
    );
  });

  it('does not require summary materialization wiring for read-only Worker summary reads', () => {
    expect(() =>
      loadWorkerConfigFromBindings({
        ...baseBindings,
        PROVON_TELEMETRY_BACKEND: 'cloudflare-basin-sql',
        PROVON_BASIN_SQL_ACCOUNT_ID: 'account_1',
        PROVON_BASIN_SQL_BUCKET: 'telemetry-bucket',
        PROVON_BASIN_SQL_NAMESPACE: 'provon',
        PROVON_BASIN_SQL_TOKEN: 'secret-token',
      }),
    ).not.toThrow();
  });

  it('accepts default summary reads when the telemetry writer Worker has a summary materialization queue', () => {
    const config = loadWorkerConfigFromBindings(
      {
        ...baseBindings,
        PROVON_TELEMETRY_BACKEND: 'cloudflare-basin-sql',
        PROVON_BASIN_SQL_ACCOUNT_ID: 'account_1',
        PROVON_BASIN_SQL_BUCKET: 'telemetry-bucket',
        PROVON_BASIN_SQL_NAMESPACE: 'provon',
        PROVON_BASIN_SQL_TOKEN: 'secret-token',
        PROVON_TELEMETRY_SUMMARY_QUEUE: queue(),
      },
      {
        requireTelemetrySummaryQueueForSummaryReads: true,
      },
    );

    expect(config.telemetryBackend?.kind).toBe('cloudflare-basin-sql');
  });

  it('requires a summary queue when default summary reads are enabled for a telemetry writer Worker', () => {
    expect(() =>
      loadWorkerConfigFromBindings(
        {
          ...baseBindings,
          PROVON_TELEMETRY_BACKEND: 'cloudflare-basin-sql',
          PROVON_BASIN_SQL_ACCOUNT_ID: 'account_1',
          PROVON_BASIN_SQL_BUCKET: 'telemetry-bucket',
          PROVON_BASIN_SQL_NAMESPACE: 'provon',
          PROVON_BASIN_SQL_TOKEN: 'secret-token',
        },
        {
          requireTelemetrySummaryQueueForSummaryReads: true,
        },
      ),
    ).toThrow(/requires PROVON_TELEMETRY_SUMMARY_QUEUE/);
  });

  it('allows telemetry writer Workers to opt back to append-only span reads without a summary queue', () => {
    expect(() =>
      loadWorkerConfigFromBindings(
        {
          ...baseBindings,
          PROVON_TELEMETRY_BACKEND: 'cloudflare-basin-sql',
          PROVON_BASIN_SQL_ACCOUNT_ID: 'account_1',
          PROVON_BASIN_SQL_BUCKET: 'telemetry-bucket',
          PROVON_BASIN_SQL_NAMESPACE: 'provon',
          PROVON_BASIN_SQL_TOKEN: 'secret-token',
          PROVON_TELEMETRY_QUERY_SOURCE: 'append-only-spans',
        },
        {
          requireTelemetrySummaryQueueForSummaryReads: true,
        },
      ),
    ).not.toThrow();
  });

  it('ignores bindings Workers no longer consume, even with invalid values', () => {
    const config = loadWorkerConfigFromBindings({
      ...baseBindings,
      PROVON_TELEMETRY_BACKEND: 'cloudflare-basin-sql',
      PROVON_BASIN_SQL_ACCOUNT_ID: 'account_1',
      PROVON_BASIN_SQL_BUCKET: 'telemetry-bucket',
      PROVON_BASIN_SQL_NAMESPACE: 'provon',
      PROVON_BASIN_SQL_TOKEN: 'secret-token',
      ...({
        PROVON_SEED: 'banana',
        PROVON_OTLP_WORKER_INTERVAL_MS: 'not-a-number',
        PROVON_OTLP_CLEANUP_INTERVAL_MS: '-5',
        PROVON_OTLP_CLEANUP_OLDER_THAN_MS: 'abc',
        PROVON_DATA_RETENTION_INTERVAL_MS: '-1',
        PROVON_TELEMETRY_SPANS_TABLE: 'wrong_table',
      } as Record<string, string>),
    });

    expect(config.otlp.workerIntervalMs).toBe(DEFAULT_OTLP_WORKER_INTERVAL_MS);
    expect(config.otlp.cleanupIntervalMs).toBe(DEFAULT_OTLP_CLEANUP_INTERVAL_MS);
    expect(config.otlp.cleanupOlderThanMs).toBe(DEFAULT_OTLP_CLEANUP_OLDER_THAN_MS);
    expect(config.dataRetention.intervalMs).toBe(DEFAULT_DATA_RETENTION_INTERVAL_MS);
    expect('seed' in config).toBe(false);
  });

  it('still validates OTLP limits Workers keep reading', () => {
    expect(() =>
      loadWorkerConfigFromBindings({
        ...baseBindings,
        PROVON_TELEMETRY_BACKEND: 'cloudflare-basin-sql',
        PROVON_BASIN_SQL_ACCOUNT_ID: 'account_1',
        PROVON_BASIN_SQL_BUCKET: 'telemetry-bucket',
        PROVON_BASIN_SQL_TOKEN: 'secret-token',
        PROVON_OTLP_MAX_BYTES: '0',
      }),
    ).toThrow('PROVON_OTLP_MAX_BYTES: must be a positive integer');
  });

  it('keeps wrangler examples minimal by default and explicit about optional telemetry expansion', () => {
    const api = wranglerApiExampleSource;
    const otel = wranglerOtelExampleSource;
    const pipeline = wranglerTelemetryPipelineExampleSource;

    for (const source of [api, otel, pipeline]) {
      expect(source).toContain('PROVON_TELEMETRY_QUERY_SOURCE = "summaries"');
      expect(source).toContain('PROVON_TELEMETRY_PAYLOAD_RETENTION = "all"');
      expect(source).not.toContain('PROVON_TELEMETRY_CONVERSATION_SUMMARIES_TABLE');
      expect(source).not.toContain('PROVON_TELEMETRY_USER_SUMMARIES_TABLE');
      expect(source).not.toContain('PROVON_TELEMETRY_TIME_BUCKET_AGGREGATES_TABLE');
      expect(source).toContain('binding = "PROVON_TELEMETRY_WAREHOUSE_EXECUTOR"');
    }

    for (const source of [otel, pipeline]) {
      expect(source).not.toContain('[[pipelines]]');
    }
    for (const source of [otel, pipeline]) {
      expect(source).toContain('binding = "PROVON_TELEMETRY_SUMMARY_QUEUE"');
      expect(source).toContain('queue = "provon-demo-telemetry-summary"');
    }
    expect(api).not.toContain('binding = "PROVON_TELEMETRY_SUMMARY_QUEUE"');
    expect(pipeline).toContain('queue = "provon-demo-telemetry-summary"');
  });

  it('keeps ingest retry exhaustion owned by the worker runtime instead of platform DLQ', () => {
    const pipeline = wranglerTelemetryPipelineExampleSource;

    expect(pipeline).toContain('binding = "PROVON_INGEST_DLQ"');
    expect(pipeline).toContain('queue = "provon-demo-ingest-dlq"');
    expect(pipeline).toContain('max_retries = 10');
    expect(pipeline).not.toContain('dead_letter_queue = "provon-demo-ingest-dlq"');
  });

  it('routes telemetry warehouse mutations through the internal Worker Container service', () => {
    const pipeline = wranglerTelemetryPipelineExampleSource;
    const diagnostics = wranglerDiagnosticsExampleSource;
    const telemetryWarehouse = wranglerTelemetryWarehouseExampleSource;

    expect(pipeline).toContain('binding = "PROVON_TELEMETRY_WAREHOUSE_EXECUTOR"');
    expect(pipeline).toContain('service = "provon-demo-telemetry-warehouse"');
    expect(diagnostics).toContain('class_name = "DiagnosticsCoordinatorDurableObject"');
    expect(telemetryWarehouse).toContain('name = "provon-demo-telemetry-warehouse"');
    expect(telemetryWarehouse).toContain('workers_dev = false');
    expect(telemetryWarehouse).toContain('name = "provon-demo-telemetry-warehouse-executor"');
    expect(telemetryWarehouse).toContain('class_name = "TelemetryWarehouseExecutorContainer"');
    expect(telemetryWarehouse).toContain('image = "./Dockerfile.telemetry-warehouse"');
    expect(telemetryWarehouse).toContain('max_instances = 100');
    expect(telemetryWarehouse).toContain('instance_type = "lite"');
    expect(telemetryWarehouse).toContain('PROVON_TELEMETRY_WAREHOUSE_CACHE_MAX_TABLES = "256"');
    expect(telemetryWarehouse).not.toContain('PROVON_TELEMETRY_WAREHOUSE_CONTAINER_GENERATION');
    expect(TELEMETRY_WAREHOUSE_EXECUTOR_SHARD_COUNT).toBe(64);
    // Catalog token is injected as a Worker secret at release time; the example
    // template must not render an empty secret-text placeholder that conflicts
    // with `wrangler secret bulk`.
    expect(telemetryWarehouse).not.toContain('PROVON_BASIN_CATALOG_TOKEN');
  });
});

function queue() {
  return {
    async send() {},
  };
}
