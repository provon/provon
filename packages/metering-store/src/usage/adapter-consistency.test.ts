import { readFile } from 'node:fs/promises';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient } from '@libsql/client';
import { drizzle as drizzleD1 } from 'drizzle-orm/d1';
import { migrate } from 'drizzle-orm/libsql/migrator';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMeteringDb, type MeteringDb } from '../db/metering-db.js';
import { LibsqlMeteredUsageLedger } from './libsql-metered-usage-ledger.js';
import { D1MeteredUsageLedger } from './d1-metered-usage-ledger.js';
import { LibsqlBackedD1Database } from './__mocks__/libsql-backed-d1-database.js';
import * as schema from '../schema/index.js';
import type { MeteredUsageFactInput, MeteredUsageLedger, RebuildDailyBucket } from './ledger.js';
import { DEFAULT_USAGE_REPLAY_WINDOW_MS } from './receipts.js';

/**
 * The Node (libSQL) and D1 aggregate adapters must return identical summaries
 * for identical commit sequences, including per-fact receipt replays, deadlines
 * and pending warehouse deliveries.
 */
const FACTS: readonly MeteredUsageFactInput[] = [
  {
    organizationId: 'org_1',
    projectId: 'p',
    meter: 'telemetry_records',
    meteredObjectId: 'span-1',
    usageUnits: 1,
    occurredAt: Date.UTC(2026, 0, 15),
  },
  {
    organizationId: 'org_1',
    projectId: 'p',
    meter: 'model_tokens',
    requestedModel: 'auto',
    resolvedModel: 'fixture/model',
    meteredObjectId: 'inference_1',
    usageUnits: 7,
    tokenUsage: { input: 4, cacheRead: 1, cacheWrite: 0, output: 2, reasoning: 0 },
    occurredAt: Date.UTC(2026, 0, 15),
  },
  {
    organizationId: 'org_1',
    projectId: 'p2',
    meter: 'storage_byte_days',
    meteredObjectId: 'span-1',
    usageUnits: 180_000,
    occurredAt: Date.UTC(2026, 0, 16),
  },
];

const JAN = Date.UTC(2026, 0, 1);
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.UTC(2026, 0, 20));
});
afterEach(() => vi.useRealTimers());

describe('aggregate consistency across the Node (libSQL) and D1 ledgers', () => {
  it('rotates attempted receipts so one failure cannot starve other pending facts', async () => {
    const node = await nodeLedger();
    const d1 = await d1Ledger();
    try {
      for (const ledger of [node.ledger, d1.ledger]) {
        await ledger.commitUsageFacts({
          facts: [FACTS[0]!, { ...FACTS[0]!, meteredObjectId: 'second' }],
        });
        const first = (await ledger.listPendingUsageFacts({ limit: 1 }))[0]!;
        await ledger.recordUsageDeliveryAttempt({ ids: [first.id] });
        const next = (await ledger.listPendingUsageFacts({ limit: 1 }))[0]!;
        expect(next.id).not.toBe(first.id);
        expect(
          (await ledger.listPendingUsageFacts({ ids: [first.id], limit: 1 }))[0]!.recordedAt,
        ).toBe(first.recordedAt);
        await expect(ledger.listPendingUsageFacts({ limit: 0 })).rejects.toThrow(
          'positive safe integer',
        );
      }
    } finally {
      node.close();
      d1.close();
    }
  });

  it('retains identities for 90 days even when the admission window is shortened and then enlarged', async () => {
    const options = { replayWindowMs: 10 * 24 * 60 * 60 * 1000 };
    const node = await nodeLedger(options);
    const d1 = await d1Ledger(options);
    try {
      for (const ledger of [node.ledger, d1.ledger]) {
        options.replayWindowMs = 10 * 24 * 60 * 60 * 1000;
        vi.setSystemTime(Date.UTC(2026, 0, 20));
        await ledger.commitUsageFacts({ facts: [FACTS[0]!] });
        const pending = await ledger.listPendingUsageFacts({ limit: 1 });
        await ledger.acknowledgeUsageFacts({ ids: [pending[0]!.id] });
        vi.setSystemTime(FACTS[0]!.occurredAt + 30 * 24 * 60 * 60 * 1000);
        expect(await ledger.pruneUsageReceipts({})).toEqual({ deleted: 0 });
        options.replayWindowMs = DEFAULT_USAGE_REPLAY_WINDOW_MS;
        expect(await ledger.commitUsageFacts({ facts: [FACTS[0]!] })).toEqual({
          committed: false,
          factsCommitted: 0,
        });
      }
    } finally {
      node.close();
      d1.close();
    }
  });

  it('rejects conflicting duplicates before any write and counts identical duplicates once', async () => {
    const node = await nodeLedger();
    const d1 = await d1Ledger();
    try {
      for (const ledger of [node.ledger, d1.ledger]) {
        await expect(
          ledger.commitUsageFacts({
            facts: [FACTS[0]!, { ...FACTS[0]!, usageUnits: 2 }],
          }),
        ).rejects.toThrow('Conflicting usage facts');
        expect(await ledger.listPendingUsageFacts({ limit: 1 })).toEqual([]);
        expect(await ledger.commitUsageFacts({ facts: [FACTS[0]!, FACTS[0]!] })).toEqual({
          committed: true,
          factsCommitted: 1,
        });
        expect(
          (await ledger.getPeriodUsage({ organizationId: 'org_1', periodStart: JAN })).usageByMeter
            .telemetry_records,
        ).toBe(1);
      }
    } finally {
      node.close();
      d1.close();
    }
  });
  it('retains unacknowledged facts beyond the replay deadline and rejects replay after delivered receipts are pruned', async () => {
    const node = await nodeLedger();
    const d1 = await d1Ledger();
    try {
      for (const ledger of [node.ledger, d1.ledger]) {
        vi.setSystemTime(Date.UTC(2026, 0, 20));
        await ledger.commitUsageFacts({ facts: [FACTS[0]!] });
        const pending = await ledger.listPendingUsageFacts({ limit: 10 });
        expect(pending).toHaveLength(1);
        expect(pending[0]!.fact).toEqual(FACTS[0]);
        const deadline = FACTS[0]!.occurredAt + DEFAULT_USAGE_REPLAY_WINDOW_MS;
        vi.setSystemTime(deadline);
        expect(await ledger.pruneUsageReceipts({})).toEqual({ deleted: 0 });
        expect(await ledger.commitUsageFacts({ facts: [FACTS[0]!] })).toEqual({
          committed: false,
          factsCommitted: 0,
        });
        await ledger.acknowledgeUsageFacts({ ids: [pending[0]!.id] });
        expect(await ledger.listPendingUsageFacts({ limit: 10 })).toEqual([]);
        expect(await ledger.pruneUsageReceipts({})).toEqual({ deleted: 1 });
        await expect(ledger.commitUsageFacts({ facts: [FACTS[0]!] })).rejects.toThrow(
          'outside the replay window',
        );
        expect(
          (await ledger.getPeriodUsage({ organizationId: 'org_1', periodStart: JAN })).usageByMeter
            .telemetry_records,
        ).toBe(1);
      }
    } finally {
      node.close();
      d1.close();
    }
  });

  it('rejects an expired fact before committing any valid sibling and accepts one millisecond before its deadline', async () => {
    const node = await nodeLedger();
    const d1 = await d1Ledger();
    try {
      const expired = FACTS[0]!;
      const deadline = expired.occurredAt + DEFAULT_USAGE_REPLAY_WINDOW_MS;
      for (const ledger of [node.ledger, d1.ledger]) {
        vi.setSystemTime(deadline);
        await expect(
          ledger.commitUsageFacts({
            facts: [expired, { ...expired, meteredObjectId: 'fresh', occurredAt: deadline }],
          }),
        ).rejects.toThrow('outside the replay window');
        expect(await ledger.listPendingUsageFacts({ limit: 10 })).toEqual([]);
        expect(
          (await ledger.getPeriodUsage({ organizationId: 'org_1', periodStart: JAN })).usageByMeter
            .telemetry_records,
        ).toBe(0);
        vi.setSystemTime(deadline - 1);
        expect(await ledger.commitUsageFacts({ facts: [expired] })).toEqual({
          committed: true,
          factsCommitted: 1,
        });
      }
    } finally {
      node.close();
      d1.close();
    }
  });
  it('returns identical period and window summaries after commits and replays', async () => {
    const node = await nodeLedger();
    const d1 = await d1Ledger();
    try {
      for (const ledger of [node.ledger, d1.ledger]) {
        await ledger.commitUsageFacts({ facts: [...FACTS] });
        // Per-fact marker replay: same facts, different call batch.
        await ledger.commitUsageFacts({ facts: [FACTS[0]!, FACTS[1]!] });
      }

      for (const ledger of [node.ledger, d1.ledger]) {
        expect(await ledger.getPeriodUsage({ organizationId: 'org_1', periodStart: JAN })).toEqual({
          usageByMeter: {
            gateway_requests: 0,
            telemetry_records: 1,
            check_runs: 0,
            model_tokens: 7,
            storage_byte_days: 180_000,
          },
        });
        expect(
          await ledger.getModelTokenUsage({
            organizationId: 'org_1',
            start: new Date(JAN),
            end: new Date(Date.UTC(2026, 1, 1)),
          }),
        ).toEqual({ total: 7, input: 4, cacheRead: 1, cacheWrite: 0, output: 2, reasoning: 0 });
      }
    } finally {
      node.close();
      d1.close();
    }
  });

  it('rebuilds daily and period rows by overwrite, matching raw GROUP BY totals on both backends', async () => {
    const node = await nodeLedger();
    const d1 = await d1Ledger();
    try {
      // Seed divergent incremental state, then rebuild from authoritative raw
      // daily totals (telemetry corrected 1 -> 5).
      for (const ledger of [node.ledger, d1.ledger]) {
        await ledger.commitUsageFacts({ facts: [...FACTS] });

        const rawDaily: readonly RebuildDailyBucket[] = [
          {
            projectId: 'p',
            meter: 'telemetry_records',
            day: '2026-01-15',
            units: 5,
            inputTokens: null,
            cacheReadInputTokens: null,
            cacheCreationInputTokens: null,
            outputTokens: null,
            reasoningTokens: null,
          },
          {
            projectId: 'p',
            meter: 'model_tokens',
            day: '2026-01-15',
            units: 7,
            inputTokens: 4,
            cacheReadInputTokens: 1,
            cacheCreationInputTokens: 0,
            outputTokens: 2,
            reasoningTokens: 0,
          },
          {
            projectId: 'p2',
            meter: 'storage_byte_days',
            day: '2026-01-16',
            units: 180_000,
            inputTokens: null,
            cacheReadInputTokens: null,
            cacheCreationInputTokens: null,
            outputTokens: null,
            reasoningTokens: null,
          },
        ];

        const result = await ledger.replaceUsageAggregates({
          organizationId: 'org_1',
          startDay: '2026-01-01',
          endDay: '2026-01-31',
          periodStart: JAN,
          daily: rawDaily,
        });
        expect(result).toEqual({ dailyRows: 3, periodRows: 3 });

        expect(await ledger.getPeriodUsage({ organizationId: 'org_1', periodStart: JAN })).toEqual({
          usageByMeter: {
            gateway_requests: 0,
            telemetry_records: 5,
            check_runs: 0,
            model_tokens: 7,
            storage_byte_days: 180_000,
          },
        });
        expect(
          await ledger.getUsage({
            organizationId: 'org_1',
            start: new Date(Date.UTC(2026, 0, 15)),
            end: new Date(Date.UTC(2026, 0, 16)),
          }),
        ).toMatchObject({ usageByMeter: { telemetry_records: 5, model_tokens: 7 } });

        // Rebuilding the covered period with no raw totals zeroes both layers;
        // it is a full overwrite, not an increment.
        await ledger.replaceUsageAggregates({
          organizationId: 'org_1',
          startDay: '2026-01-01',
          endDay: '2026-01-31',
          periodStart: JAN,
          daily: [],
        });
        expect(await ledger.getPeriodUsage({ organizationId: 'org_1', periodStart: JAN })).toEqual({
          usageByMeter: {
            gateway_requests: 0,
            telemetry_records: 0,
            check_runs: 0,
            model_tokens: 0,
            storage_byte_days: 0,
          },
        });
      }
    } finally {
      node.close();
      d1.close();
    }
  });
});

let dbCounter = 0;

function tempPath(label: string): string {
  dbCounter += 1;
  return join(tmpdir(), `provon-metering-${label}-${process.pid}-${dbCounter}.db`);
}

async function nodeLedger(options: import('./receipts.js').UsageLedgerOptions = {}) {
  const path = tempPath('node');
  rmSync(path, { force: true });
  const client = createClient({ url: `file:${path}` });
  await migrate(createMeteringDb(client), {
    migrationsFolder: resolve(dirname(fileURLToPath(import.meta.url)), '../../drizzle'),
  });
  const ledger: MeteredUsageLedger = new LibsqlMeteredUsageLedger(
    createMeteringDb(client),
    options,
  );
  return {
    ledger,
    close: () => {
      client.close();
      rmSync(path, { force: true });
    },
  };
}

async function d1Ledger(options: import('./receipts.js').UsageLedgerOptions = {}) {
  const path = tempPath('d1');
  rmSync(path, { force: true });
  const client = createClient({ url: `file:${path}` });
  const ddl = await readFile(
    new URL('../../drizzle/0000_adorable_centennial.sql', import.meta.url),
    'utf8',
  );
  for (const statement of ddl.split('--> statement-breakpoint')) {
    if (statement.trim()) await client.execute(statement);
  }
  const ledger: MeteredUsageLedger = new D1MeteredUsageLedger(
    drizzleD1(new LibsqlBackedD1Database(client) as unknown as D1Database, {
      schema,
    }) as unknown as MeteringDb,
    options,
  );
  return {
    ledger,
    close: () => {
      client.close();
      rmSync(path, { force: true });
    },
  };
}
