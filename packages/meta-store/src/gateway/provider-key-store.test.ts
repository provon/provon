import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createClient, type Client } from '@libsql/client';
import { encryptGatewayCredential } from '@provon/gateway/providers/credential-secrets';
import { describe, expect, it } from 'vitest';
import { createMetaDb } from '../db/meta-db.js';
import {
  gatewayProviderCredentials,
  gatewayProviderKeys,
  gatewayProviderKeyModelBindings,
} from '../schema/gateway-provider-keys.js';
import {
  createDrizzleGatewayProviderKeyManagementStore,
  createDrizzleGatewayProviderKeyStore,
} from './provider-key-store.js';

describe('Gateway provider key resolver', () => {
  it('resolves BYOK upstreams from provider keys before legacy gateway settings', async () => {
    const client = createTestClient();
    await createMinimalProviderKeySchema(client);
    const db = createMetaDb(client);
    const encryptedSecret = 'encrypted-secret-1';
    const embeddingsEncryptedSecret = 'encrypted-secret-2';

    await db.insert(gatewayProviderKeys).values({
      id: 'target_1',
      orgId: 'org_1',
      projectId: 'project_1',
      provider: 'openai-compatible',
      driverId: 'openai-compatible',
      displayName: 'Primary OpenAI-compatible',
      enabled: true,
      baseUrl: 'https://api.openai.test/v1',
      endpointConfigJson: {
        mode: 'base-url',
        baseUrl: 'https://api.openai.test/v1',
        enabledEndpoints: ['chat-completions'],
        endpointBridges: { responses: 'chat-completions' },
      },
      authType: 'byok',
      priority: 0,
      headerOverridesJson: { 'x-key-override': 'true' },
      createdAt: 1,
      updatedAt: 1,
    });
    await db.insert(gatewayProviderCredentials).values({
      id: 'credential_1',
      orgId: 'org_1',
      projectId: 'project_1',
      keyId: 'target_1',
      encryptedSecret,
      enabled: true,
      priority: 0,
      createdAt: 1,
      updatedAt: 1,
    });
    await db.insert(gatewayProviderKeys).values({
      id: 'target_2',
      orgId: 'org_1',
      projectId: 'project_1',
      provider: 'openai-compatible',
      driverId: 'openai-compatible',
      displayName: 'Embeddings OpenAI-compatible',
      enabled: true,
      baseUrl: 'https://api.embeddings.test/v1',
      authType: 'byok',
      priority: 1,
      createdAt: 1,
      updatedAt: 1,
    });
    await db.insert(gatewayProviderCredentials).values({
      id: 'credential_2',
      orgId: 'org_1',
      projectId: 'project_1',
      keyId: 'target_2',
      encryptedSecret: embeddingsEncryptedSecret,
      enabled: true,
      priority: 0,
      createdAt: 1,
      updatedAt: 1,
    });
    await db.insert(gatewayProviderKeyModelBindings).values({
      id: 'binding_1',
      orgId: 'org_1',
      projectId: 'project_1',
      keyId: 'target_1',
      gatewayModelId: 'gpt-4o',
      normalizedGatewayModelId: 'gpt-4o',
      upstreamModelId: 'openai/gpt-4o',
      normalizedUpstreamModelId: 'openai/gpt-4o',
      endpointTypesJson: ['chat-completions'],
      featuresJson: ['tool-calling', 'vision-input'],
      metadataJson: { upstream: 'seeded' },
      source: 'manual',
      enabled: true,
      createdAt: 1,
      updatedAt: 1,
    });
    await db.insert(gatewayProviderKeyModelBindings).values({
      id: 'binding_2',
      orgId: 'org_1',
      projectId: 'project_1',
      keyId: 'target_2',
      gatewayModelId: 'gpt-4o',
      normalizedGatewayModelId: 'gpt-4o',
      upstreamModelId: 'text-embedding-3-large',
      normalizedUpstreamModelId: 'text-embedding-3-large',
      endpointTypesJson: ['embeddings'],
      source: 'manual',
      enabled: true,
      createdAt: 1,
      updatedAt: 1,
    });

    const keyStore = createDrizzleGatewayProviderKeyStore({ db });
    const selectCounter = countSelects(client);
    const keys = await keyStore.listEnabled({
      organizationId: 'org_1',
      projectId: 'project_1',
      provider: 'openai-compatible',
      authType: 'byok',
    });
    expect(keys[0]?.modelBindings[0]).toMatchObject({
      gatewayModelId: 'gpt-4o',
      upstreamModelId: 'openai/gpt-4o',
      features: ['tool-calling', 'vision-input'],
      metadata: { upstream: 'seeded' },
    });
    expect(keys).toHaveLength(2);
    expect(keys[0]).toMatchObject({
      id: 'target_1',
      endpointConfig: {
        endpointBridges: { responses: 'chat-completions' },
      },
      credentials: [{ id: 'credential_1', encryptedSecret }],
    });
    expect(keys[1]).toMatchObject({
      id: 'target_2',
      credentials: [{ id: 'credential_2', encryptedSecret: embeddingsEncryptedSecret }],
    });
    expect(selectCounter.count).toBe(2);
  });

  it('does not multiply credentials by capabilities for the same key', async () => {
    const client = createTestClient();
    await createMinimalProviderKeySchema(client);
    const db = createMetaDb(client);

    await db.insert(gatewayProviderKeys).values({
      id: 'target_1',
      orgId: 'org_1',
      projectId: 'project_1',
      provider: 'openai-compatible',
      driverId: 'openai-compatible',
      displayName: 'Primary OpenAI-compatible',
      enabled: true,
      baseUrl: 'https://api.openai.test/v1',
      authType: 'byok',
      priority: 0,
      createdAt: 1,
      updatedAt: 1,
    });
    await db.insert(gatewayProviderCredentials).values([
      {
        id: 'credential_1',
        orgId: 'org_1',
        projectId: 'project_1',
        keyId: 'target_1',
        encryptedSecret: 'encrypted-secret-1',
        enabled: true,
        priority: 0,
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: 'credential_2',
        orgId: 'org_1',
        projectId: 'project_1',
        keyId: 'target_1',
        encryptedSecret: 'encrypted-secret-2',
        enabled: true,
        priority: 1,
        createdAt: 1,
        updatedAt: 1,
      },
    ]);
    await db.insert(gatewayProviderKeyModelBindings).values([
      {
        id: 'binding_1',
        orgId: 'org_1',
        projectId: 'project_1',
        keyId: 'target_1',
        gatewayModelId: 'gpt-4o',
        normalizedGatewayModelId: 'gpt-4o',
        upstreamModelId: 'gpt-4o',
        normalizedUpstreamModelId: 'gpt-4o',
        endpointTypesJson: ['chat-completions'],
        source: 'manual',
        enabled: true,
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: 'binding_2',
        orgId: 'org_1',
        projectId: 'project_1',
        keyId: 'target_1',
        gatewayModelId: 'text-embedding-3-large',
        normalizedGatewayModelId: 'text-embedding-3-large',
        upstreamModelId: 'text-embedding-3-large',
        normalizedUpstreamModelId: 'text-embedding-3-large',
        endpointTypesJson: ['embeddings'],
        source: 'manual',
        enabled: true,
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: 'binding_3',
        orgId: 'org_1',
        projectId: 'project_1',
        keyId: 'target_1',
        gatewayModelId: 'whisper-1',
        normalizedGatewayModelId: 'whisper-1',
        upstreamModelId: 'whisper-1',
        normalizedUpstreamModelId: 'whisper-1',
        endpointTypesJson: ['audio-transcriptions'],
        source: 'manual',
        enabled: true,
        createdAt: 1,
        updatedAt: 1,
      },
    ]);

    const keyStore = createDrizzleGatewayProviderKeyStore({ db });
    const selectCounter = countSelects(client);
    const keys = await keyStore.listEnabled({
      organizationId: 'org_1',
      projectId: 'project_1',
      provider: 'openai-compatible',
      authType: 'byok',
    });

    expect(keys).toHaveLength(1);
    expect(keys[0]?.credentials.map((credential) => credential.id)).toEqual([
      'credential_1',
      'credential_2',
    ]);
    expect(keys[0]?.modelBindings.map((binding) => binding.id).sort()).toEqual([
      'binding_1',
      'binding_2',
      'binding_3',
    ]);
    expect(keys[0]?.credentials).toHaveLength(2);
    expect(keys[0]?.modelBindings).toHaveLength(3);
    expect(selectCounter.count).toBe(2);
  });

  it('projects a masked secret for managed credentials without exposing the ciphertext', async () => {
    const client = createTestClient();
    await createMinimalProviderKeySchema(client);
    const db = createMetaDb(client);
    const credentialSecretKey = 'test-credential-secret-key';
    const apiKey = 'sk-proj-abcdefghijklmnopwxyz';

    await db.insert(gatewayProviderKeys).values({
      id: 'target_1',
      orgId: 'org_1',
      projectId: 'project_1',
      provider: 'openai-compatible',
      driverId: 'openai-compatible',
      displayName: 'Primary OpenAI-compatible',
      enabled: true,
      authType: 'byok',
      priority: 0,
      createdAt: 1,
      updatedAt: 1,
    });
    await db.insert(gatewayProviderCredentials).values({
      id: 'credential_1',
      orgId: 'org_1',
      projectId: 'project_1',
      keyId: 'target_1',
      encryptedSecret: await encryptGatewayCredential({
        authSecret: credentialSecretKey,
        projectId: 'project_1',
        credentialId: 'credential_1',
        secret: JSON.stringify({ apiKey }),
      }),
      enabled: true,
      priority: 0,
      createdAt: 1,
      updatedAt: 1,
    });

    const manager = createDrizzleGatewayProviderKeyManagementStore({
      db,
      credentialSecretKey,
    });
    const keys = await manager.list({ organizationId: 'org_1', projectId: 'project_1' });

    expect(keys[0]?.credentials[0]).toMatchObject({
      id: 'credential_1',
      hasSecret: true,
      maskedSecret: 'sk-proj-abcdef...wxyz',
    });
    expect(keys[0]?.credentials[0]).not.toHaveProperty('encryptedSecret');
  });
});

describe('Gateway provider key model binding deletion', () => {
  it('is idempotent when the binding was already removed', async () => {
    const client = createTestClient();
    await createMinimalProviderKeySchema(client);
    const db = createMetaDb(client);
    await db.insert(gatewayProviderKeys).values({
      id: 'key_1',
      orgId: 'org_1',
      projectId: 'project_1',
      provider: 'openai',
      driverId: 'openai',
      displayName: 'OpenAI key',
      enabled: true,
      baseUrl: null,
      authType: 'byok',
      priority: 0,
      createdAt: 1,
      updatedAt: 1,
    });
    const manager = createDrizzleGatewayProviderKeyManagementStore({
      db,
      credentialSecretKey: 'test-secret',
    });
    const binding = await manager.upsertModelBinding({
      organizationId: 'org_1',
      projectId: 'project_1',
      keyId: 'key_1',
      gatewayModelId: 'gpt-test',
      endpointTypes: ['chat-completions'],
    });

    await expect(
      manager.deleteModelBinding({
        organizationId: 'org_1',
        projectId: 'project_1',
        keyId: 'key_1',
        bindingId: binding.id,
      }),
    ).resolves.toBeUndefined();
    // A retried delete after a committed removal must not throw.
    await expect(
      manager.deleteModelBinding({
        organizationId: 'org_1',
        projectId: 'project_1',
        keyId: 'key_1',
        bindingId: binding.id,
      }),
    ).resolves.toBeUndefined();

    const keys = await manager.list({ organizationId: 'org_1', projectId: 'project_1' });
    expect(keys[0]?.modelBindings ?? []).toHaveLength(0);
  });
});

function createTestClient(): Client {
  return createClient({
    url: `file:${join(tmpdir(), `provon-provider-key-${randomUUID()}.db`)}`,
  });
}

async function createMinimalProviderKeySchema(client: Client): Promise<void> {
  await client.batch([
    `CREATE TABLE organizations (
      id TEXT PRIMARY KEY,
      slug TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'standard',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      deleted_at INTEGER
    )`,
    `CREATE TABLE projects (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL,
      slug TEXT NOT NULL,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      raw_payload_retention_days INTEGER NOT NULL DEFAULT 30,
      archive_enabled INTEGER NOT NULL DEFAULT 1,
      default_dashboard_id TEXT,
      activated_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      deleted_at INTEGER
    )`,
    `CREATE TABLE gateway_provider_keys (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      driver_id TEXT NOT NULL,
      provider_kind TEXT NOT NULL DEFAULT 'preset',
      display_name TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      base_url TEXT,
      endpoint_config_json TEXT,
      auth_scheme_json TEXT,
      auth_type TEXT NOT NULL DEFAULT 'byok',
      priority INTEGER NOT NULL DEFAULT 0,
      timeout_ms INTEGER,
      fallback_policy_json TEXT,
      retry_policy_json TEXT,
      circuit_breaker_policy_json TEXT,
      header_overrides_json TEXT NOT NULL DEFAULT '{}',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      deleted_at INTEGER
    )`,
    `CREATE TABLE gateway_provider_credentials (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      key_id TEXT NOT NULL,
      label TEXT,
      encrypted_secret TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      priority INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      deleted_at INTEGER
    )`,
    `CREATE TABLE gateway_provider_key_model_bindings (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      key_id TEXT NOT NULL,
      gateway_model_id TEXT NOT NULL,
      normalized_gateway_model_id TEXT NOT NULL,
      upstream_model_id TEXT NOT NULL,
      normalized_upstream_model_id TEXT NOT NULL,
      endpoint_types_json TEXT NOT NULL DEFAULT '[]',
        features_json TEXT NOT NULL DEFAULT '[]',
        metadata_json TEXT NOT NULL DEFAULT '{}',
      source TEXT NOT NULL DEFAULT 'manual',
      enabled INTEGER NOT NULL DEFAULT 1,
      context_window INTEGER,
      max_output_tokens INTEGER,
      pricing_profile_id TEXT,
      last_synced_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
  ]);
  await client.batch([
    `INSERT INTO organizations (id, slug, name, created_at, updated_at)
     VALUES ('org_1', 'org-1', 'Org 1', 0, 0)`,
    `INSERT INTO projects (id, org_id, slug, name, created_at, updated_at)
     VALUES ('project_1', 'org_1', 'project-1', 'Project 1', 0, 0)`,
  ]);
}

function countSelects(client: Client): { readonly count: number } {
  let count = 0;
  const execute = client.execute.bind(client);
  client.execute = ((statement: Parameters<Client['execute']>[0]) => {
    const sql = typeof statement === 'string' ? statement : statement.sql;
    if (sql.trimStart().toLowerCase().startsWith('select')) count += 1;
    return execute(statement);
  }) as Client['execute'];
  return {
    get count() {
      return count;
    },
  };
}
