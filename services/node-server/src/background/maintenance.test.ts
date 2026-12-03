import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GatewayUsageMaintenance } from '@provon/api/host/assembly';
import type { GatewayStaleReservationConfig } from '../config/environment.js';
import { startGatewayUsageStaleReservationLoop } from './maintenance.js';
import { startUsageReceiptMaintenanceLoop } from './maintenance.js';
import { createClient } from '@libsql/client';
import { migrate } from 'drizzle-orm/libsql/migrator';
import { createMeteringDb } from '@provon/metering-store/db/metering-db';
import { LibsqlMeteredUsageLedger } from '@provon/metering-store/usage/libsql-metered-usage-ledger';
import { WarehouseUsageRecorder } from '@provon/api/bindings/warehouse-usage-recorder';
import { DuckDBUsageFactStore } from '@provon/telemetry-store/usage/duckdb-usage-fact-store';
import type { UsageFactSink } from '@provon/telemetry-store/usage/usage-fact-sink';
import { createDuckDBExecutor } from '../platform/duckdb/query-executor.js';
import { ensureDuckDBTelemetrySchema } from '../platform/duckdb/schema.js';
import { join, resolve } from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Node durable usage receipt recovery', () => {
  it('delivers an expired pending fact after restart and prunes only after real DuckDB acknowledgment', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'provon-receipt-recovery-'));
    const client = createClient({ url: `file:${join(directory, 'metering.db')}` });
    const db = createMeteringDb(client);
    const executor = createDuckDBExecutor({ localPath: ':memory:' });
    try {
      await migrate(db, {
        migrationsFolder: resolve(
          import.meta.dirname,
          '../../../../packages/metering-store/drizzle',
        ),
      });
      await ensureDuckDBTelemetrySchema(executor);
      let now = Date.UTC(2026, 0, 15);
      const ledger = new LibsqlMeteredUsageLedger(db, { now: () => now });
      const raw = new DuckDBUsageFactStore({ executor });
      let offline = true;
      const sink: UsageFactSink = {
        async appendUsageFacts(input) {
          if (offline) throw new Error('warehouse offline');
          await raw.appendUsageFacts(input);
        },
      };
      const fact = {
        organizationId: 'org_1',
        projectId: 'p',
        meter: 'telemetry_records' as const,
        meteredObjectId: 'restart',
        usageUnits: 1,
        occurredAt: now,
      };
      await expect(
        new WarehouseUsageRecorder(ledger, sink).commit({ facts: [fact] }),
      ).rejects.toThrow('receipts remain pending');
      const original = (await ledger.listPendingUsageFacts({ limit: 1 }))[0]!;
      now += 100 * 24 * 60 * 60 * 1000;
      expect(await ledger.pruneUsageReceipts({})).toEqual({ deleted: 0 });
      offline = false;
      const restarted = new WarehouseUsageRecorder(ledger, sink);
      const loop = startUsageReceiptMaintenanceLoop({
        usageLedger: ledger,
        usageRecorder: restarted,
        intervalMs: 60_000,
      });
      await loop!.stop();
      expect(await ledger.listPendingUsageFacts({ limit: 1 })).toEqual([]);
      const result = await executor.execute({
        sql: 'SELECT id, units, occurred_at, recorded_at FROM usage_facts',
        params: [],
      });
      expect(result.rows).toEqual([
        {
          id: original.id,
          units: 1n,
          occurred_at: BigInt(fact.occurredAt),
          recorded_at: BigInt(original.recordedAt),
        },
      ]);
      expect(
        (
          await ledger.getPeriodUsage({
            organizationId: 'org_1',
            periodStart: Date.UTC(2026, 0, 1),
          })
        ).usageByMeter.telemetry_records,
      ).toBe(1);
      await expect(restarted.commit({ facts: [fact] })).rejects.toThrow(
        'outside the replay window',
      );
    } finally {
      client.close();
      await executor.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
});

describe('Node Gateway usage stale reservation reconciliation', () => {
  it('does not start without a Gateway usage maintenance handle', () => {
    expect(
      startGatewayUsageStaleReservationLoop({
        staleReservationConfig: gatewayStaleReservationConfig(),
      }),
    ).toBeNull();
  });

  it('respects the usage reconciliation disabled switch', () => {
    const releaseStaleReservations = vi.fn();

    const loop = startGatewayUsageStaleReservationLoop({
      ...runtimeWithUsageMaintenance(releaseStaleReservations),
      staleReservationConfig: gatewayStaleReservationConfig({ enabled: false }),
    });

    expect(loop).toBeNull();
    expect(releaseStaleReservations).not.toHaveBeenCalled();
  });

  it('releases stale usage reservations immediately with configured stale age and batch size', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(99_999);
    const releaseStaleReservations = vi.fn().mockResolvedValue({ cancelled: 1, releasedValue: 12 });
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);

    const loop = startGatewayUsageStaleReservationLoop({
      ...runtimeWithUsageMaintenance(releaseStaleReservations),
      staleReservationConfig: gatewayStaleReservationConfig({
        intervalMs: 1000,
        olderThanMs: 12345,
        limit: 7,
      }),
    });
    await Promise.resolve();

    expect(loop).not.toBeNull();
    expect(releaseStaleReservations).toHaveBeenCalledWith({
      olderThanMs: 12345,
      nowMs: 99_999,
      limit: 7,
    });
    expect(info).toHaveBeenCalledWith(
      '[gateway-usage-reconciliation] released stale reservations',
      {
        cancelled: 1,
        releasedValue: 12,
      },
    );

    now.mockRestore();
    await loop?.stop();
  });

  it('stops scheduled usage reconciliation ticks', async () => {
    vi.useFakeTimers();
    const releaseStaleReservations = vi.fn().mockResolvedValue({ cancelled: 0, releasedValue: 0 });

    const loop = startGatewayUsageStaleReservationLoop({
      ...runtimeWithUsageMaintenance(releaseStaleReservations),
      staleReservationConfig: gatewayStaleReservationConfig({ intervalMs: 1000 }),
    });
    await Promise.resolve();
    releaseStaleReservations.mockClear();

    await loop?.stop();
    await vi.advanceTimersByTimeAsync(1000);

    expect(releaseStaleReservations).not.toHaveBeenCalled();
  });
});

function gatewayStaleReservationConfig(
  overrides: Partial<GatewayStaleReservationConfig> = {},
): GatewayStaleReservationConfig {
  return {
    enabled: true,
    intervalMs: 60_000,
    olderThanMs: 10 * 60_000,
    limit: 100,
    ...overrides,
  };
}

function runtimeWithUsageMaintenance(
  releaseStaleReservations: GatewayUsageMaintenance['releaseStaleReservations'],
): { gatewayUsageMaintenance: GatewayUsageMaintenance } {
  return {
    gatewayUsageMaintenance: {
      releaseStaleReservations,
    },
  };
}
