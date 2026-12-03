import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { createClient, type Client } from '@libsql/client';
import { createLibsqlSqlExecutor } from '@provon/meta-store/sql/libsql-executor';
import { LibsqlMeteredUsageLedger } from '@provon/metering-store/usage/libsql-metered-usage-ledger';
import { createMeteringDb } from '@provon/metering-store/db/metering-db';
import { createMetaDb } from '@provon/meta-store/db/meta-db';
import { DrizzleBackgroundCoordinatorLeaseStore } from '@provon/meta-store/background/coordinator-lease-store';
import type { ServerConfig } from './config/environment.js';
import { applyMeteringDbMigrations } from './platform/libsql/migrations/metering.js';
import { coordinateSqliteClient } from './platform/libsql/client.js';
import { applyMetaDbMigrations } from './platform/libsql/migrations/meta.js';
import { applyGatewayDbMigrations } from './platform/libsql/migrations/gateway.js';
import { applyJobsDbMigrations } from './platform/libsql/migrations/jobs.js';

export interface NodeServerDatabases {
  readonly dbUrl: string;
  readonly meteringDbUrl: string;
  readonly jobsDbUrl: string;
  readonly gatewayDbUrl: string;
  readonly client: Client;
  readonly meteringClient: Client;
  /** Background job queues; isolated so ingestion backlog cannot stall the control plane. */
  readonly jobsClient: Client;
  /** Gateway runtime state, written on the request path. */
  readonly gatewayClient: Client;
  readonly clients: readonly Client[];
  readonly metaSql: ReturnType<typeof createLibsqlSqlExecutor>;
  readonly metaDb: ReturnType<typeof createMetaDb>;
  readonly backgroundCoordinatorLeaseStore: DrizzleBackgroundCoordinatorLeaseStore;
  readonly usageLedger: LibsqlMeteredUsageLedger;
}

export async function createNodeServerDatabases(
  config: ServerConfig,
): Promise<NodeServerDatabases> {
  const dbUrl = config.metaDb.url;
  const authToken = config.metaDb.authToken;
  const meteringDbUrl = config.meteringDb.url;
  const meteringAuthToken = config.meteringDb.authToken;
  const jobsDbUrl = config.jobsDb.url;
  const jobsAuthToken = config.jobsDb.authToken;
  const gatewayDbUrl = config.gatewayDb.url;
  const gatewayAuthToken = config.gatewayDb.authToken;

  // Ensure parent dir exists for file-mode databases.
  for (const url of [dbUrl, meteringDbUrl, jobsDbUrl, gatewayDbUrl]) {
    await ensureFileDatabaseParentDir(url);
  }

  const rawClient = createSqlExecutor(dbUrl, authToken);
  const client = await coordinateSqliteClient(rawClient);
  const metaSql = createLibsqlSqlExecutor(client);
  await applyMetaDbMigrations(client);
  const metaDb = createMetaDb(client);
  const backgroundCoordinatorLeaseStore = new DrizzleBackgroundCoordinatorLeaseStore(metaDb);

  const rawMeteringClient = createSqlExecutor(meteringDbUrl, meteringAuthToken);
  const meteringClient = await coordinateSqliteClient(rawMeteringClient);
  await applyMeteringDbMigrations(meteringClient);
  const usageLedger = new LibsqlMeteredUsageLedger(createMeteringDb(meteringClient), {
    replayWindowMs: config.metering.usageReplayWindowMs,
  });

  const rawJobsClient = createSqlExecutor(jobsDbUrl, jobsAuthToken);
  const jobsClient = await coordinateSqliteClient(rawJobsClient);
  await applyJobsDbMigrations(jobsClient);

  const rawGatewayClient = createSqlExecutor(gatewayDbUrl, gatewayAuthToken);
  const gatewayClient = await coordinateSqliteClient(rawGatewayClient);
  await applyGatewayDbMigrations(gatewayClient);

  return {
    dbUrl,
    meteringDbUrl,
    jobsDbUrl,
    gatewayDbUrl,
    client,
    meteringClient,
    jobsClient,
    gatewayClient,
    clients: [client, meteringClient, jobsClient, gatewayClient],
    metaSql,
    metaDb,
    backgroundCoordinatorLeaseStore,
    usageLedger,
  };
}

async function ensureFileDatabaseParentDir(url: string): Promise<void> {
  if (!url.startsWith('file:')) return;
  const filePath = url.slice('file:'.length);
  await mkdir(dirname(filePath), { recursive: true });
}

function createSqlExecutor(url: string, authToken: string | undefined): Client {
  return createClient(authToken ? { url, authToken } : { url });
}
