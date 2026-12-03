import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createClient, type Client } from '@libsql/client';
import { describe, expect, it } from 'vitest';
import { createMetaDb } from '../db/meta-db.js';
import { readGatewayToolCheckConfig } from './tool-check-settings.js';

describe('gateway tool check settings', () => {
  it('treats a project without gateway settings as protection off', async () => {
    const client = createTestClient();
    await createProjectGatewaySettingsSchema(client);
    const db = createMetaDb(client);

    await expect(readGatewayToolCheckConfig(db, 'project_1')).resolves.toEqual({
      config: { mode: 'off' },
      rules: [],
    });
  });

  it('reads only the guardrail policy from stored settings', async () => {
    const client = createTestClient();
    await createProjectGatewaySettingsSchema(client);
    await client.execute({
      sql: `INSERT INTO project_gateway_settings
        (project_id, enabled, config_json, created_at, updated_at)
        VALUES (?, 1, ?, 1, 1)`,
      args: [
        'project_1',
        JSON.stringify({
          providers: [{ provider: 'openai', enabled: true }],
          guardrails: { mode: 'audit' },
          plugins: [
            { id: 'provon.guard.tool-call-denylist', config: { rules: [] } },
            { id: 'provon.guard.injection', enabled: false, priority: 5 },
          ],
        }),
      ],
    });
    const db = createMetaDb(client);

    await expect(readGatewayToolCheckConfig(db, 'project_1')).resolves.toEqual({
      config: { mode: 'audit' },
      rules: [
        { id: 'provon.guard.tool-call-denylist', enabled: true, config: { rules: [] } },
        { id: 'provon.guard.injection', enabled: false, priority: 5 },
      ],
    });
  });
});

function createTestClient(): Client {
  return createClient({
    url: `file:${join(tmpdir(), `provon-tool-check-settings-${randomUUID()}.db`)}`,
  });
}

async function createProjectGatewaySettingsSchema(client: Client): Promise<void> {
  await client.execute(`CREATE TABLE project_gateway_settings (
    project_id TEXT PRIMARY KEY NOT NULL,
    enabled INTEGER DEFAULT 0 NOT NULL,
    config_json TEXT DEFAULT '{}' NOT NULL,
    encrypted_secret TEXT,
    last_error TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`);
}
