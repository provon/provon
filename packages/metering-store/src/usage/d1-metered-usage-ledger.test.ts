import { readFile } from 'node:fs/promises';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient, type Client } from '@libsql/client';
import { drizzle as drizzleD1 } from 'drizzle-orm/d1';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { D1MeteredUsageLedger } from './d1-metered-usage-ledger.js';
import { LibsqlBackedD1Database } from './__mocks__/libsql-backed-d1-database.js';
import type { MeteringDb } from '../db/metering-db.js';
import * as schema from '../schema/index.js';
import type { MeteredUsageFactInput } from './ledger.js';

/** Test-only D1 handle: production D1 handles are built in the Cloudflare entrypoint. */
function createMeteringDbFromD1(d1: D1Database): MeteringDb {
  return drizzleD1(d1, { schema }) as unknown as MeteringDb;
}

const JAN = Date.UTC(2026, 0, 1);
const JAN_15 = Date.UTC(2026, 0, 15, 12);
const JAN_16 = Date.UTC(2026, 0, 16, 9);
const FEB = Date.UTC(2026, 1, 1);
const MID_JAN_WINDOW = {
  start: new Date(Date.UTC(2026, 0, 10)),
  end: new Date(Date.UTC(2026, 0, 20)),
};
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(JAN_16);
});
afterEach(() => vi.useRealTimers());

function telemetryFact(meteredObjectId: string, occurredAt = JAN_15): MeteredUsageFactInput {
  return {
    organizationId: 'org_1',
    projectId: 'p',
    meter: 'telemetry_records',
    meteredObjectId,
    usageUnits: 1,
    occurredAt,
  };
}

describe('D1MeteredUsageLedger', () => {
  it('recovers a partially committed request without repeating successful groups', async () => {
    const fixture = await createFixture();
    try {
      const batch = vi.spyOn(fixture.db, 'batch');
      batch.mockImplementationOnce((statements) =>
        Object.getPrototypeOf(fixture.db).batch.call(fixture.db, statements),
      );
      batch.mockRejectedValueOnce(new Error('second atomic group failed'));
      const ledger = new D1MeteredUsageLedger(createMeteringDbFromD1(fixture.db));
      const facts = Array.from({ length: 450 }, (_, index) => telemetryFact(`partial-${index}`));
      await expect(ledger.commitUsageFacts({ facts })).rejects.toThrow(
        'second atomic group failed',
      );
      expect(
        (await ledger.getPeriodUsage({ organizationId: 'org_1', periodStart: JAN })).usageByMeter
          .telemetry_records,
      ).toBe(200);
      expect(await ledger.listPendingUsageFacts({ limit: 500 })).toHaveLength(200);
      expect(await ledger.commitUsageFacts({ facts: [...facts].reverse() })).toEqual({
        committed: true,
        factsCommitted: 250,
      });
      expect(
        (await ledger.getPeriodUsage({ organizationId: 'org_1', periodStart: JAN })).usageByMeter
          .telemetry_records,
      ).toBe(450);
      expect(await ledger.listPendingUsageFacts({ limit: 500 })).toHaveLength(450);
    } finally {
      fixture.close();
    }
  });

  it('rolls back receipt inserts when an aggregate statement fails within a D1 batch', async () => {
    const fixture = await createFixture();
    try {
      await fixture.db
        .prepare(
          "CREATE TRIGGER fail_usage BEFORE INSERT ON usage_fact_daily BEGIN SELECT RAISE(ABORT, 'aggregate failed'); END",
        )
        .run();
      const ledger = new D1MeteredUsageLedger(createMeteringDbFromD1(fixture.db));
      await expect(ledger.commitUsageFacts({ facts: [telemetryFact('rollback')] })).rejects.toThrow(
        'aggregate failed',
      );
      expect(await ledger.listPendingUsageFacts({ limit: 10 })).toEqual([]);
      await fixture.db.prepare('DROP TRIGGER fail_usage').run();
      expect(await ledger.commitUsageFacts({ facts: [telemetryFact('rollback')] })).toEqual({
        committed: true,
        factsCommitted: 1,
      });
    } finally {
      fixture.close();
    }
  });

  it('increments daily and period accumulators and stays idempotent on replay', async () => {
    const fixture = await createFixture();
    const ledger = new D1MeteredUsageLedger(createMeteringDbFromD1(fixture.db));
    const facts = Array.from({ length: 25 }, (_, index) => telemetryFact(`span-${index}`));

    expect(await ledger.commitUsageFacts({ facts })).toEqual({
      committed: true,
      factsCommitted: 25,
    });
    expect(await ledger.commitUsageFacts({ facts })).toEqual({
      committed: false,
      factsCommitted: 0,
    });

    const period = await ledger.getPeriodUsage({ organizationId: 'org_1', periodStart: JAN });
    expect(period.usageByMeter.telemetry_records).toBe(25);
    expect(
      (await ledger.getUsage({ organizationId: 'org_1', ...MID_JAN_WINDOW })).usageByMeter
        .telemetry_records,
    ).toBe(25);
    fixture.close();
  });

  it('commits a large fact set across multiple atomic groups without losing or double counting', async () => {
    const fixture = await createFixture();
    const ledger = new D1MeteredUsageLedger(createMeteringDbFromD1(fixture.db));
    // Distinct project per fact forces a distinct daily/period bucket per fact,
    // so the commit spans several atomic marker groups.
    const facts: MeteredUsageFactInput[] = Array.from({ length: 450 }, (_, index) => ({
      organizationId: 'org_1',
      projectId: `p-${index}`,
      meter: 'telemetry_records',
      meteredObjectId: `span-${index}`,
      usageUnits: 1,
      occurredAt: JAN_15,
    }));

    expect(await ledger.commitUsageFacts({ facts })).toMatchObject({
      committed: true,
      factsCommitted: 450,
    });
    expect(await ledger.commitUsageFacts({ facts })).toEqual({
      committed: false,
      factsCommitted: 0,
    });

    expect(
      (await ledger.getPeriodUsage({ organizationId: 'org_1', periodStart: JAN })).usageByMeter
        .telemetry_records,
    ).toBe(450);
    expect(
      (await ledger.getUsage({ organizationId: 'org_1', ...MID_JAN_WINDOW })).usageByMeter
        .telemetry_records,
    ).toBe(450);
    fixture.close();
  });

  it('dedupes facts across reordered and overlapping batches', async () => {
    const fixture = await createFixture();
    const ledger = new D1MeteredUsageLedger(createMeteringDbFromD1(fixture.db));
    const facts = [telemetryFact('rec-0'), telemetryFact('rec-1')];
    await ledger.commitUsageFacts({ facts });
    await ledger.commitUsageFacts({ facts: [facts[1]!, facts[0]!, facts[1]!] });
    await ledger.commitUsageFacts({ facts: [facts[1]!] });

    expect(
      (await ledger.getPeriodUsage({ organizationId: 'org_1', periodStart: JAN })).usageByMeter
        .telemetry_records,
    ).toBe(2);
    fixture.close();
  });

  it('sums token columns across days and categories within the window', async () => {
    const fixture = await createFixture();
    const ledger = new D1MeteredUsageLedger(createMeteringDbFromD1(fixture.db));

    await ledger.commitUsageFacts({
      facts: [
        {
          organizationId: 'org_1',
          projectId: 'project_1',
          meter: 'model_tokens',
          requestedModel: 'auto',
          resolvedModel: 'fixture/model',
          meteredObjectId: 'inference_1',
          usageUnits: 7,
          tokenUsage: { input: 4, cacheRead: 1, cacheWrite: 0, output: 2, reasoning: 0 },
          occurredAt: JAN_15,
        },
        {
          organizationId: 'org_1',
          projectId: 'project_1',
          meter: 'check_runs',
          meteredObjectId: 'analysis_1',
          usageUnits: 1,
          occurredAt: JAN_15,
        },
      ],
    });
    await ledger.commitUsageFacts({
      facts: [
        {
          organizationId: 'org_1',
          projectId: 'project_2',
          meter: 'model_tokens',
          requestedModel: 'auto',
          resolvedModel: 'fixture/model',
          meteredObjectId: 'inference_2',
          usageUnits: 3,
          tokenUsage: { input: 1, cacheRead: 0, cacheWrite: 0, output: 2, reasoning: 0 },
          occurredAt: JAN_16,
        },
      ],
    });

    await expect(
      ledger.getUsage({ organizationId: 'org_1', start: new Date(JAN), end: new Date(FEB) }),
    ).resolves.toEqual({
      usageByMeter: {
        gateway_requests: 0,
        telemetry_records: 0,
        check_runs: 1,
        model_tokens: 10,
        storage_byte_days: 0,
      },
    });
    await expect(
      ledger.getModelTokenUsage({
        organizationId: 'org_1',
        start: new Date(JAN),
        end: new Date(FEB),
      }),
    ).resolves.toEqual({
      total: 10,
      input: 5,
      cacheRead: 1,
      cacheWrite: 0,
      output: 4,
      reasoning: 0,
    });
    fixture.close();
  });

  it('returns empty summaries without aggregates', async () => {
    const fixture = await createFixture();
    const ledger = new D1MeteredUsageLedger(createMeteringDbFromD1(fixture.db));
    await expect(
      ledger.getUsage({ organizationId: 'org_1', start: new Date(0), end: new Date(FEB) }),
    ).resolves.toEqual({
      usageByMeter: {
        gateway_requests: 0,
        telemetry_records: 0,
        check_runs: 0,
        model_tokens: 0,
        storage_byte_days: 0,
      },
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
    fixture.close();
  });

  it('prunes only delivered expired receipts and never aggregate rows', async () => {
    const fixture = await createFixture();
    const ledger = new D1MeteredUsageLedger(createMeteringDbFromD1(fixture.db));

    await ledger.commitUsageFacts({ facts: [telemetryFact('s1')] });
    const pending = await ledger.listPendingUsageFacts({ limit: 10 });
    await ledger.acknowledgeUsageFacts({ ids: pending.map((receipt) => receipt.id) });
    const result = await ledger.pruneUsageReceipts({
      now: Date.now() + 100 * 24 * 60 * 60 * 1000,
    });
    expect(result.deleted).toBe(1);
    expect(
      (await ledger.getPeriodUsage({ organizationId: 'org_1', periodStart: JAN })).usageByMeter
        .telemetry_records,
    ).toBe(1);
    fixture.close();
  });
});

let dbCounter = 0;

async function createFixture(): Promise<{ db: D1Database; close(): void }> {
  dbCounter += 1;
  const path = join(tmpdir(), `provon-metering-d1-${process.pid}-${dbCounter}.db`);
  rmSync(path, { force: true });
  const client = createClient({ url: `file:${path}` });
  await createUsageSchema(client);
  return {
    db: new LibsqlBackedD1Database(client) as unknown as D1Database,
    close: () => {
      client.close();
      rmSync(path, { force: true });
    },
  };
}

async function createUsageSchema(client: Client): Promise<void> {
  const ddl = await readFile(
    new URL('../../drizzle/0000_adorable_centennial.sql', import.meta.url),
    'utf8',
  );
  for (const statement of ddl.split('--> statement-breakpoint')) {
    if (statement.trim()) await client.execute(statement);
  }
}
