import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createClient, type Client } from '@libsql/client';
import { migrate } from 'drizzle-orm/libsql/migrator';
import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMetaDb } from '../db/meta-db.js';
import {
  createDrizzleMcpCredentialAuditStore,
  DrizzleMcpCredentialAuditStore,
} from './credential-audit-store.js';

const ORG_ID = 'org-1';
const PROJECT_ID = 'project-1';

const MIGRATIONS_FOLDER = join(dirname(fileURLToPath(import.meta.url)), '../../drizzle');

async function setupMetaDb() {
  const dbPath = join(tmpdir(), `provon-meta-store-${randomUUID()}.db`);
  const client = createClient({ url: `file:${dbPath}` });
  await migrate(createMetaDb(client), { migrationsFolder: MIGRATIONS_FOLDER });
  await client.executeMultiple(
    `INSERT INTO organizations (id, slug, name, created_at, updated_at)
     VALUES ('org-1', 'org-1', 'Test Organization', 1, 1);
     INSERT INTO projects (id, org_id, slug, name, created_at, updated_at)
     VALUES ('project-1', 'org-1', 'project-1', 'Test Project', 1, 1);`,
  );
  return { client, dbPath, db: createMetaDb(client) };
}

function teardownMetaDb(client: Client, dbPath: string): void {
  client.close();
  rmSync(dbPath, { force: true });
}

describe('DrizzleMcpCredentialAuditStore', () => {
  let client: Client;
  let dbPath: string;
  let store: DrizzleMcpCredentialAuditStore;

  beforeEach(async () => {
    const meta = await setupMetaDb();
    client = meta.client;
    dbPath = meta.dbPath;
    store = createDrizzleMcpCredentialAuditStore({ db: meta.db, now: () => 1_000 });
  });

  afterEach(() => teardownMetaDb(client, dbPath));

  it('appends immutable lifecycle events scoped to a server, oldest first', async () => {
    await store.append({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: 'server_1',
      credentialId: 'cred_1',
      actorKind: 'user',
      actorRef: 'user_42',
      action: 'credential_created',
      outcome: 'succeeded',
    });
    await store.append({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: 'server_1',
      credentialId: 'cred_1',
      actorKind: 'system',
      actorRef: 'ping',
      action: 'credential_tested',
      outcome: 'succeeded',
    });
    await store.append({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: 'server_1',
      credentialId: 'cred_2',
      actorKind: 'api_key',
      actorRef: 'key_9',
      action: 'credential_promoted',
      outcome: 'succeeded',
    });

    const events = await store.listForServer({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: 'server_1',
    });
    expect(events.map((event) => event.action)).toEqual([
      'credential_created',
      'credential_tested',
      'credential_promoted',
    ]);
    for (const event of events) {
      expect(event).toMatchObject({
        organizationId: ORG_ID,
        projectId: PROJECT_ID,
        serverId: 'server_1',
      });
      // The append-only shape must never carry secret material or request data.
      expect(JSON.stringify(event)).not.toMatch(/token|secret|password/i);
    }
  });

  it('records failed isolation tests and credential revocation', async () => {
    await store.append({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: 'server_1',
      credentialId: 'cred_1',
      actorKind: 'system',
      actorRef: 'ping',
      action: 'credential_test_failed',
      outcome: 'failed',
    });
    await store.append({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: 'server_1',
      credentialId: 'cred_1',
      actorKind: 'user',
      actorRef: 'user_7',
      action: 'credential_revoked',
      outcome: 'succeeded',
    });

    const events = await store.listForServer({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: 'server_1',
    });
    expect(events.map((event) => [event.action, event.outcome])).toEqual([
      ['credential_test_failed', 'failed'],
      ['credential_revoked', 'succeeded'],
    ]);
  });

  it('scopes events so another server sees none of this trail', async () => {
    await store.append({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: 'server_1',
      credentialId: 'cred_1',
      actorKind: 'user',
      actorRef: 'user_1',
      action: 'credential_paused',
      outcome: 'succeeded',
    });
    expect(
      await store.listForServer({
        organizationId: ORG_ID,
        projectId: PROJECT_ID,
        serverId: 'server_other',
      }),
    ).toEqual([]);
  });
});
