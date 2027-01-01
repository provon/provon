import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createClient, type Client } from '@libsql/client';
import { describe, expect, it } from 'vitest';
import { createMetaDb } from '../db/meta-db.js';
import {
  getCachedGatewaySettings,
  getGatewaySettings,
  upsertGatewaySettings,
} from './settings-store.js';

describe('gateway settings persistence', () => {
  it('reads the persisted settings on every lookup', async () => {
    const client = createTestClient();
    await createOrganizationGatewaySettingsSchema(client);
    await client.execute({
      sql: `INSERT INTO organization_gateway_settings
        (org_id, enabled, config_json, created_at, updated_at)
        VALUES (?, 0, '{}', 1, 1)`,
      args: ['org_1'],
    });
    const db = createMetaDb(client);
    const now = 1_000;

    await expect(
      getCachedGatewaySettings(db, { organizationId: 'org_1' }, { nowMs: now, ttlMs: 1_000 }),
    ).resolves.toMatchObject({ enabled: false });

    await client.execute({
      sql: `UPDATE organization_gateway_settings SET enabled = 1, updated_at = 2 WHERE org_id = ?`,
      args: ['org_1'],
    });

    await expect(
      getCachedGatewaySettings(db, { organizationId: 'org_1' }, { nowMs: now, ttlMs: 1_000 }),
    ).resolves.toMatchObject({ enabled: true });
  });

  it('round-trips the composite guardrails slice without dropping it', async () => {
    const client = createTestClient();
    await createOrganizationGatewaySettingsSchema(client);
    const db = createMetaDb(client);

    await upsertGatewaySettings(db, {
      organizationId: 'org_2',
      enabled: true,
      config: {
        providers: [],
        guardrails: { mode: 'audit' },
        plugins: [
          {
            id: 'provon.guard.pii',
            enabled: true,
            config: { action: 'block', categories: ['email'] },
          },
        ],
      },
      encryptedSecret: null,
    });

    const record = await getGatewaySettings(db, { organizationId: 'org_2' });
    expect(record?.config.guardrails).toEqual({ mode: 'audit' });
    expect(record?.config.plugins).toMatchObject([{ id: 'provon.guard.pii', enabled: true }]);
  });

  it('returns legacy rows verbatim without synthesizing capability slices', async () => {
    const client = createTestClient();
    await createOrganizationGatewaySettingsSchema(client);
    await client.execute({
      sql: `INSERT INTO organization_gateway_settings
        (org_id, enabled, config_json, created_at, updated_at)
        VALUES (?, 1, '{}', 1, 1)`,
      args: ['org_3'],
    });
    const db = createMetaDb(client);
    const record = await getGatewaySettings(db, { organizationId: 'org_3' });
    // The persistence adapter is raw; slice defaults are applied by the API
    // assembly mapping (gateway/settings/document).
    expect(record?.config).toEqual({});
  });
});

function createTestClient(): Client {
  return createClient({
    url: `file:${join(tmpdir(), `provon-gateway-settings-${randomUUID()}.db`)}`,
  });
}

async function createOrganizationGatewaySettingsSchema(client: Client): Promise<void> {
  await client.execute(`CREATE TABLE organization_gateway_settings (
    org_id TEXT PRIMARY KEY NOT NULL,
    enabled INTEGER DEFAULT 0 NOT NULL,
    config_json TEXT DEFAULT '{}' NOT NULL,
    encrypted_secret TEXT,
    last_error TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`);
}
