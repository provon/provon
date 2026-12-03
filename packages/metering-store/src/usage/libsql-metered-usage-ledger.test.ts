import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient } from '@libsql/client';
import { migrate } from 'drizzle-orm/libsql/migrator';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMeteringDb } from '../db/metering-db.js';
import { LibsqlMeteredUsageLedger } from './libsql-metered-usage-ledger.js';
import type { MeteredUsageFactInput } from './ledger.js';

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

describe('LibsqlMeteredUsageLedger', () => {
  it('increments daily and period accumulators and stays idempotent on replay', async () => {
    const temp = createTempClient();
    const client = temp.client;
    await createUsageSchema(client);
    const ledger = new LibsqlMeteredUsageLedger(createMeteringDb(client));

    const facts = Array.from({ length: 25 }, (_, index) => telemetryFact(`span-${index}`));
    const first = await ledger.commitUsageFacts({ facts });
    expect(first).toEqual({ committed: true, factsCommitted: 25 });
    const replay = await ledger.commitUsageFacts({ facts });
    expect(replay).toEqual({ committed: false, factsCommitted: 0 });

    const period = await ledger.getPeriodUsage({ organizationId: 'org_1', periodStart: JAN });
    expect(period.usageByMeter.telemetry_records).toBe(25);
    const window = await ledger.getUsage({ organizationId: 'org_1', ...MID_JAN_WINDOW });
    expect(window.usageByMeter.telemetry_records).toBe(25);
    client.close();
    rmSync(temp.path, { force: true });
  });

  it('dedupes facts across reordered, split and overlapping batches', async () => {
    const temp = createTempClient();
    const client = temp.client;
    await createUsageSchema(client);
    const ledger = new LibsqlMeteredUsageLedger(createMeteringDb(client));

    const facts = [telemetryFact('rec-0'), telemetryFact('rec-1')];
    await ledger.commitUsageFacts({ facts });
    await ledger.commitUsageFacts({ facts: [facts[1]!, facts[0]!, facts[1]!] });
    await ledger.commitUsageFacts({ facts: [facts[1]!] });

    const period = await ledger.getPeriodUsage({ organizationId: 'org_1', periodStart: JAN });
    expect(period.usageByMeter.telemetry_records).toBe(2);
    client.close();
    rmSync(temp.path, { force: true });
  });

  it('buckets late facts by business day and sums token columns for model tokens', async () => {
    const temp = createTempClient();
    const client = temp.client;
    await createUsageSchema(client);
    const ledger = new LibsqlMeteredUsageLedger(createMeteringDb(client));

    await ledger.commitUsageFacts({
      facts: [
        telemetryFact('late', Date.UTC(2026, 0, 12)),
        {
          organizationId: 'org_1',
          projectId: 'p',
          meter: 'model_tokens',
          requestedModel: 'auto',
          resolvedModel: 'fixture/model',
          meteredObjectId: 'inference_1',
          usageUnits: 10,
          tokenUsage: { input: 5, cacheRead: 2, cacheWrite: 1, output: 1, reasoning: 1 },
          occurredAt: JAN_15,
        },
      ],
    });
    await ledger.commitUsageFacts({
      facts: [
        {
          organizationId: 'org_1',
          projectId: 'p',
          meter: 'model_tokens',
          requestedModel: 'auto',
          resolvedModel: 'fixture/model',
          meteredObjectId: 'inference_2',
          usageUnits: 4,
          tokenUsage: { input: 2, cacheRead: 0, cacheWrite: 0, output: 2, reasoning: 0 },
          occurredAt: JAN_16,
        },
      ],
    });

    const tokens = await ledger.getModelTokenUsage({
      organizationId: 'org_1',
      start: new Date(Date.UTC(2026, 0, 1)),
      end: new Date(FEB),
    });
    expect(tokens).toEqual({
      total: 14,
      input: 7,
      cacheRead: 2,
      cacheWrite: 1,
      output: 3,
      reasoning: 1,
    });

    const window = await ledger.getUsage({ organizationId: 'org_1', ...MID_JAN_WINDOW });
    expect(window.usageByMeter).toMatchObject({ telemetry_records: 1, model_tokens: 14 });
    client.close();
    rmSync(temp.path, { force: true });
  });

  it('uses the explicit period anchor for period rows', async () => {
    const temp = createTempClient();
    const client = temp.client;
    await createUsageSchema(client);
    const ledger = new LibsqlMeteredUsageLedger(createMeteringDb(client));
    const commercialAnchor = Date.UTC(2026, 0, 9);

    await ledger.commitUsageFacts({ facts: [telemetryFact('s1')], periodStart: commercialAnchor });

    expect(
      (await ledger.getPeriodUsage({ organizationId: 'org_1', periodStart: commercialAnchor }))
        .usageByMeter.telemetry_records,
    ).toBe(1);
    expect(
      (await ledger.getPeriodUsage({ organizationId: 'org_1', periodStart: JAN })).usageByMeter
        .telemetry_records,
    ).toBe(0);
    client.close();
    rmSync(temp.path, { force: true });
  });

  it('prunes only delivered expired receipts and never aggregate rows', async () => {
    const temp = createTempClient();
    const client = temp.client;
    await createUsageSchema(client);
    const ledger = new LibsqlMeteredUsageLedger(createMeteringDb(client));

    await ledger.commitUsageFacts({ facts: [telemetryFact('s1', JAN_15)] });
    const pending = await ledger.listPendingUsageFacts({ limit: 10 });
    await ledger.acknowledgeUsageFacts({ ids: pending.map((receipt) => receipt.id) });
    const result = await ledger.pruneUsageReceipts({
      now: Date.now() + 100 * 24 * 60 * 60 * 1000,
    });
    expect(result.deleted).toBe(1);

    // Aggregates survive marker pruning.
    const period = await ledger.getPeriodUsage({ organizationId: 'org_1', periodStart: JAN });
    expect(period.usageByMeter.telemetry_records).toBe(1);
    client.close();
    rmSync(temp.path, { force: true });
  });

  it('rejects mixed organizations and conflicting duplicate facts before writing', async () => {
    const temp = createTempClient();
    const client = temp.client;
    await createUsageSchema(client);
    const ledger = new LibsqlMeteredUsageLedger(createMeteringDb(client));

    await expect(
      ledger.commitUsageFacts({
        facts: [telemetryFact('a'), { ...telemetryFact('b'), organizationId: 'org_2' }],
      }),
    ).rejects.toThrow('one organization');

    await expect(
      ledger.commitUsageFacts({
        facts: [telemetryFact('a'), { ...telemetryFact('a'), usageUnits: 2 }],
      }),
    ).rejects.toThrow('Conflicting usage facts');

    await expect(ledger.commitUsageFacts({ facts: [] })).resolves.toEqual({
      committed: false,
      factsCommitted: 0,
    });
    client.close();
    rmSync(temp.path, { force: true });
  });
});

let dbCounter = 0;

function createTempClient(): { client: ReturnType<typeof createClient>; path: string } {
  dbCounter += 1;
  const path = join(tmpdir(), `provon-metering-ledger-${process.pid}-${dbCounter}.db`);
  rmSync(path, { force: true });
  return { client: createClient({ url: `file:${path}` }), path };
}

async function createUsageSchema(client: ReturnType<typeof createClient>): Promise<void> {
  await migrate(createMeteringDb(client), {
    migrationsFolder: resolve(dirname(fileURLToPath(import.meta.url)), '../../drizzle'),
  });
}
