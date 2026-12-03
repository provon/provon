import { loadServerConfig } from '../config/environment.js';
import { createNodeServerDatabases } from '../databases.js';
import { createDuckDBConnectionManager } from '../platform/duckdb/connections.js';
import { createUsageAggregateRebuilder } from '../platform/duckdb/usage-rebuild.js';
import { utcDayStart, utcMonthStart } from '@provon/metering-store/usage/time-bucket';

export interface RebuildUsageCliArgs {
  readonly organizationId: string;
  readonly startDay: string;
  readonly endDay: string;
  /** Period anchor epoch ms; defaults to the UTC natural month containing startDay. */
  readonly periodStart: number;
}

export interface RebuildUsageCliDeps {
  readonly loadConfig?: typeof loadServerConfig;
  readonly log?: (message: string) => void;
}

const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;

/** Strict `yyyy-MM-dd` check; rejects rollover dates like 2026-02-30. */
function isValidDayKey(day: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) return false;
  const [, year, month, date] = match;
  const normalized = new Date(Date.UTC(Number(year), Number(month) - 1, Number(date)))
    .toISOString()
    .slice(0, 10);
  return normalized === day;
}

/**
 * On-demand usage-aggregate rebuild entry for Node self-hosters (manual only;
 * there is no scheduled reconciliation). Rebuilds one organization's daily and
 * period rows for a single billing period from the raw DuckDB usage facts.
 */
export async function runUsageAggregateRebuildCli(
  argv: readonly string[],
  deps: RebuildUsageCliDeps = {},
): Promise<void> {
  const log = deps.log ?? ((message) => console.log(message));
  const args = parseArgs(argv);
  if (!args) {
    log(
      'Usage: rebuild-usage-aggregates --organization-id <id> --start-day YYYY-MM-DD --end-day YYYY-MM-DD [--period-start <epoch-ms>]',
    );
    throw new Error('usage-aggregate-rebuild requires organizationId, startDay and endDay');
  }

  const config = (deps.loadConfig ?? loadServerConfig)(process.env);
  const databases = await createNodeServerDatabases(config);
  const connections = createDuckDBConnectionManager();
  try {
    const rebuilder = createUsageAggregateRebuilder(
      config.telemetryBackend,
      connections,
      databases.usageLedger,
    );
    const result = await rebuilder.rebuild(args);
    log(
      `Rebuilt usage aggregates for ${args.organizationId} ${args.startDay}..${args.endDay} (period ${args.periodStart}): ${result.dailyRows} daily rows, ${result.periodRows} period rows`,
    );
  } finally {
    await connections.closeAll();
    for (const client of databases.clients) client.close();
  }
}

export function parseArgs(argv: readonly string[]): RebuildUsageCliArgs | null {
  const flags = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i];
    const value = argv[i + 1];
    if (key?.startsWith('--') && typeof value === 'string') flags.set(key.slice(2), value);
  }
  const organizationId = flags.get('organization-id')?.trim();
  const startDay = flags.get('start-day')?.trim();
  const endDay = flags.get('end-day')?.trim();
  if (!organizationId || !startDay || !endDay) return null;
  if (!DAY_KEY.test(startDay) || !isValidDayKey(startDay)) return null;
  if (!DAY_KEY.test(endDay) || !isValidDayKey(endDay) || startDay > endDay) return null;

  const periodStartRaw = flags.get('period-start');
  const periodStart = periodStartRaw
    ? Number(periodStartRaw)
    : utcMonthStart(utcDayStart(startDay));
  if (!Number.isSafeInteger(periodStart) || periodStart < 0) return null;

  return { organizationId, startDay, endDay, periodStart };
}
