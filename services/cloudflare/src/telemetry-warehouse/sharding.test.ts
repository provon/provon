import { describe, expect, it } from 'vitest';
import {
  TELEMETRY_WAREHOUSE_EXECUTOR_SHARD_COUNT,
  isValidIcebergIdentifier,
  namespaceFromTableIdentifier,
  telemetryWarehouseShardName,
} from './sharding.js';

describe('telemetryWarehouseShardName', () => {
  it('pins the versioned namespace-to-shard routing contract', () => {
    // Changing these expectations means namespaces move between container
    // instances, which requires draining the previous routing epoch first.
    expect(telemetryWarehouseShardName('org_1')).toBe('warehouse-v1-57');
    expect(telemetryWarehouseShardName('org_2')).toBe('warehouse-v1-00');
    expect(telemetryWarehouseShardName('org_abc')).toBe('warehouse-v1-54');
    expect(telemetryWarehouseShardName('org_provon_release_smoke')).toBe('warehouse-v1-52');
  });

  it('bounds arbitrary organizations to the complete 64-shard pool', () => {
    const counts = new Map<string, number>();

    for (let index = 0; index < 4_096; index += 1) {
      const shard = telemetryWarehouseShardName(`org_${index}`);
      expect(shard).toMatch(/^warehouse-v1-(?:[0-5][0-9]|6[0-3])$/);
      counts.set(shard, (counts.get(shard) ?? 0) + 1);
    }

    expect(counts.size).toBe(TELEMETRY_WAREHOUSE_EXECUTOR_SHARD_COUNT);
    const shardLoads = [...counts.values()];
    expect(Math.max(...shardLoads) - Math.min(...shardLoads)).toBeLessThanOrEqual(20);
  });

  it('routes one namespace to a stable shard across calls', () => {
    expect(telemetryWarehouseShardName('org_stable')).toBe(
      telemetryWarehouseShardName('org_stable'),
    );
  });
});

describe('namespaceFromTableIdentifier', () => {
  it('extracts the namespace from a qualified Iceberg table', () => {
    expect(namespaceFromTableIdentifier('org_abc.spans')).toBe('org_abc');
    expect(namespaceFromTableIdentifier('  org_abc.trace_summaries  ')).toBe('org_abc');
  });

  it('rejects identifiers that are not namespace-qualified', () => {
    expect(namespaceFromTableIdentifier('spans')).toBeUndefined();
    expect(namespaceFromTableIdentifier('.spans')).toBeUndefined();
    expect(namespaceFromTableIdentifier('org_abc.')).toBeUndefined();
    expect(namespaceFromTableIdentifier('')).toBeUndefined();
  });

  it('rejects identifiers that would need SQL quoting', () => {
    expect(namespaceFromTableIdentifier('org abc.spans')).toBeUndefined();
    expect(namespaceFromTableIdentifier('org-abc.spans')).toBeUndefined();
    expect(namespaceFromTableIdentifier('1org.spans')).toBeUndefined();
    expect(namespaceFromTableIdentifier('org."drop table".spans')).toBeUndefined();
  });
});

describe('isValidIcebergIdentifier', () => {
  it('accepts unquoted SQL identifiers', () => {
    expect(isValidIcebergIdentifier('org_abc')).toBe(true);
    expect(isValidIcebergIdentifier('_private$1')).toBe(true);
  });

  it('rejects anything that would need quoting or injects SQL', () => {
    for (const value of ['', '1org', 'org abc', 'org-abc', 'org;drop', 'org.abc', 'org"abc']) {
      expect(isValidIcebergIdentifier(value)).toBe(false);
    }
  });
});
