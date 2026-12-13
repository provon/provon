import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createClient, type Client } from '@libsql/client';
import { migrate } from 'drizzle-orm/libsql/migrator';
import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMetaDb } from '../db/meta-db.js';
import { DrizzleWebhookStore } from './webhook-store.js';

const PROJECT_ID = 'project-1';
const MIGRATIONS_FOLDER = join(dirname(fileURLToPath(import.meta.url)), '../../drizzle');

async function setupMetaDb() {
  const dbPath = join(tmpdir(), `provon-webhook-store-${randomUUID()}.db`);
  const client = createClient({ url: `file:${dbPath}` });
  await migrate(createMetaDb(client), { migrationsFolder: MIGRATIONS_FOLDER });
  await client.executeMultiple(
    `INSERT INTO organizations (id, slug, name, created_at, updated_at)
     VALUES ('org-1', 'org-1', 'Test Org', 1, 1);
     INSERT INTO projects (id, org_id, slug, name, created_at, updated_at)
     VALUES ('project-1', 'org-1', 'project-1', 'Test Project', 1, 1);`,
  );
  return { client, dbPath, db: createMetaDb(client) };
}

describe('DrizzleWebhookStore', () => {
  let client: Client;
  let dbPath: string;
  let store: DrizzleWebhookStore;

  beforeEach(async () => {
    const meta = await setupMetaDb();
    client = meta.client;
    dbPath = meta.dbPath;
    store = new DrizzleWebhookStore(meta.db as never);
  });

  afterEach(() => {
    client.close();
    rmSync(dbPath, { force: true });
  });

  it('creates, lists, updates and deletes an endpoint', async () => {
    const created = await store.createEndpoint(PROJECT_ID, {
      id: 'whep1',
      name: 'Ops',
      url: 'https://example.com/hook',
      signingSecretEncrypted: 'sealed',
      events: ['finding.created'],
      enabled: true,
      now: 100,
    });
    expect(created).toMatchObject({ id: 'whep1', events: ['finding.created'], enabled: true });

    const listed = await store.listEndpoints(PROJECT_ID);
    expect(listed.map((e) => e.id)).toEqual(['whep1']);

    const updated = await store.updateEndpoint(PROJECT_ID, 'whep1', {
      enabled: false,
      name: 'Ops2',
      now: 200,
    });
    expect(updated).toMatchObject({ enabled: false, name: 'Ops2', updatedAt: 200 });

    expect(await store.deleteEndpoint(PROJECT_ID, 'whep1')).toBe(true);
    expect(await store.getEndpoint(PROJECT_ID, 'whep1')).toBeNull();
  });

  it('fans out idempotent deliveries and atomically claims due rows', async () => {
    await store.createEndpoint(PROJECT_ID, {
      id: 'whep1',
      name: 'Ops',
      url: 'https://example.com/hook',
      signingSecretEncrypted: 'sealed',
      events: ['finding.created', 'finding.updated'],
      enabled: true,
      now: 100,
    });
    const deliveryInput = {
      endpointId: 'whep1',
      eventId: 'whev-event-1',
      eventType: 'finding.created' as const,
      payload: { hello: 'world' },
      maxAttempts: 6,
      now: 100,
    };
    const first = await store.insertDelivery(PROJECT_ID, { id: 'whdl1', ...deliveryInput });
    const duplicate = await store.insertDelivery(PROJECT_ID, { id: 'whdl2', ...deliveryInput });
    expect(first?.id).toBe('whdl1');
    expect(duplicate).toBeNull();

    const claimed = await store.claimDueDeliveries(100, 50, 300_000);
    expect(claimed.map((d) => d.id)).toEqual(['whdl1']);
    // The claim pushes nextAttemptAt into the lease, so a concurrent claim at
    // the same instant sees no due rows.
    expect(await store.claimDueDeliveries(100, 50, 300_000)).toEqual([]);

    await store.recordAttempt(PROJECT_ID, 'whdl1', {
      now: 101,
      status: 'succeeded',
      attempts: 1,
      expectedAttempts: 0,
      nextAttemptAt: 101,
      statusCode: 200,
      error: null,
      deliveredAt: 101,
    });
    expect(await store.claimDueDeliveries(10_000, 50, 300_000)).toEqual([]);

    const history = await store.listDeliveries(PROJECT_ID, { endpointId: 'whep1' });
    expect(history[0]).toMatchObject({ status: 'succeeded', attempts: 1, lastStatusCode: 200 });
  });

  it('requeue resets the attempt budget and can make pending rows due', async () => {
    await store.createEndpoint(PROJECT_ID, {
      id: 'whep2',
      name: 'Ops',
      url: 'https://example.com/hook',
      signingSecretEncrypted: 'sealed',
      events: ['finding.created'],
      enabled: true,
      now: 1,
    });
    await store.insertDelivery(PROJECT_ID, {
      id: 'whdl9',
      endpointId: 'whep2',
      eventId: 'whev-9',
      eventType: 'finding.created',
      payload: {},
      maxAttempts: 6,
      now: 1,
    });
    await store.recordAttempt(PROJECT_ID, 'whdl9', {
      now: 2,
      status: 'failed',
      attempts: 6,
      expectedAttempts: 0,
      nextAttemptAt: 9_999,
      statusCode: 500,
      error: 'boom',
      deliveredAt: null,
    });

    const requeued = await store.requeueDelivery(PROJECT_ID, 'whdl9', 100);
    expect(requeued).toMatchObject({ status: 'pending', attempts: 0, nextAttemptAt: 100 });

    // A postponed pending row becomes due immediately when its endpoint resumes.
    await store.recordAttempt(PROJECT_ID, 'whdl9', {
      now: 101,
      status: 'pending',
      attempts: 0,
      expectedAttempts: 0,
      nextAttemptAt: 5_000,
      statusCode: null,
      error: 'postponed',
      deliveredAt: null,
    });
    await store.makePendingDeliveriesDue(PROJECT_ID, 'whep2', 200);
    const claimed = await store.claimDueDeliveries(200, 10, 300_000);
    expect(claimed.map((d) => d.id)).toEqual(['whdl9']);
  });

  it('discards a stale attempt write whose expected counter no longer matches', async () => {
    await store.createEndpoint(PROJECT_ID, {
      id: 'whep3',
      name: 'Ops',
      url: 'https://example.com/hook',
      signingSecretEncrypted: 'sealed',
      events: ['finding.created'],
      enabled: true,
      now: 1,
    });
    await store.insertDelivery(PROJECT_ID, {
      id: 'whdl-stale',
      endpointId: 'whep3',
      eventId: 'whev-stale',
      eventType: 'finding.created',
      payload: {},
      maxAttempts: 6,
      now: 1,
    });
    // The claimed drainer observed attempts=0; a manual retry reset the row.
    await store.requeueDelivery(PROJECT_ID, 'whdl-stale', 50);
    // The stale drainer's outcome (still expecting 0) must not overwrite the
    // reset row... here the reset value is also 0, so simulate a newer attempt
    // by recording attempt 1 first, then let the stale expected=0 write land.
    await store.recordAttempt(PROJECT_ID, 'whdl-stale', {
      now: 51,
      status: 'succeeded',
      attempts: 1,
      expectedAttempts: 0,
      nextAttemptAt: 51,
      statusCode: 200,
      error: null,
      deliveredAt: 51,
    });
    await store.recordAttempt(PROJECT_ID, 'whdl-stale', {
      now: 52,
      status: 'failed',
      attempts: 6,
      expectedAttempts: 0,
      nextAttemptAt: 52,
      statusCode: 500,
      error: 'stale drainer',
      deliveredAt: null,
    });
    const row = await store.getDelivery(PROJECT_ID, 'whdl-stale');
    expect(row).toMatchObject({ status: 'succeeded', attempts: 1, lastStatusCode: 200 });
  });

  it('cascades deliveries when the endpoint is deleted', async () => {
    await store.createEndpoint(PROJECT_ID, {
      id: 'whep2',
      name: 'Ops',
      url: 'https://example.com/hook',
      signingSecretEncrypted: 'sealed',
      events: ['finding.created'],
      enabled: true,
      now: 1,
    });
    await store.insertDelivery(PROJECT_ID, {
      id: 'whdl9',
      endpointId: 'whep2',
      eventId: 'whev-9',
      eventType: 'finding.created',
      payload: {},
      maxAttempts: 6,
      now: 1,
    });
    await store.deleteEndpoint(PROJECT_ID, 'whep2');
    expect(await store.listDeliveries(PROJECT_ID)).toEqual([]);
  });
});
