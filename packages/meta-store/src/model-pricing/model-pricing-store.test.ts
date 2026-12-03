import { createClient, type Client } from '@libsql/client';
import { describe, expect, it } from 'vitest';
import { createMetaDb } from '../db/meta-db.js';
import { createDrizzleModelPricingStore } from './model-pricing-store.js';

describe('DrizzleModelPricingStore', () => {
  it('persists an exact provider and model selector', async () => {
    const client = await createTestClient();
    try {
      const store = createDrizzleModelPricingStore({ db: createMetaDb(client) });
      const model = await store.upsert({
        organizationId: 'org_1',
        projectId: 'project_1',
        providerId: ' Custom ',
        modelId: ' Kimi-K2.7-Code ',
        pricingTiers: [
          {
            id: 'default',
            name: 'Standard',
            isDefault: true,
            priority: 0,
            conditions: [],
            prices: { input: 0.001 },
          },
        ],
      });

      expect(model.providerId).toBe('custom');
      expect(model.modelId).toBe('Kimi-K2.7-Code');
    } finally {
      client.close();
    }
  });

  it('requires project-custom prices to be provider scoped', async () => {
    const client = await createTestClient();
    try {
      const store = createDrizzleModelPricingStore({ db: createMetaDb(client) });

      await expect(
        store.upsert({
          organizationId: 'org_1',
          projectId: 'project_1',
          providerId: null,
          modelId: 'kimi-k2.7-code',
          pricingTiers: [
            {
              id: 'default',
              name: 'Standard',
              isDefault: true,
              priority: 0,
              conditions: [],
              prices: { input: 0.001 },
            },
          ],
        }),
      ).rejects.toThrow('Custom model pricing requires a provider id');
    } finally {
      client.close();
    }
  });

  it('rolls back the definition, tiers, and prices when replacement fails', async () => {
    const client = await createTestClient();
    let now = 100;
    try {
      const store = createDrizzleModelPricingStore({
        db: createMetaDb(client),
        now: () => now,
      });
      const original = await store.upsert({
        id: 'model_price_1',
        organizationId: 'org_1',
        projectId: 'project_1',
        providerId: 'openai',
        modelId: 'original-model',
        pricingTiers: [
          {
            id: 'tier_original',
            name: 'Standard',
            isDefault: true,
            priority: 0,
            conditions: [],
            prices: { input: 0.001 },
          },
        ],
      });

      await client.executeMultiple(`
        CREATE TRIGGER reject_output_price
        BEFORE INSERT ON model_pricing_prices
        WHEN NEW.usage_type = 'output'
        BEGIN
          SELECT RAISE(ABORT, 'output price rejected');
        END;
      `);
      now = 200;

      await expect(
        store.upsert({
          id: original.id,
          organizationId: 'org_1',
          projectId: 'project_1',
          providerId: 'openai',
          modelId: 'replacement-model',
          pricingTiers: [
            {
              id: 'tier_replacement',
              name: 'Standard',
              isDefault: true,
              priority: 0,
              conditions: [],
              prices: { input: 0.002, output: 0.004 },
            },
          ],
        }),
      ).rejects.toThrow();

      await expect(
        store.list({ organizationId: 'org_1', projectId: 'project_1' }),
      ).resolves.toEqual([original]);
    } finally {
      client.close();
    }
  });

  it('lets a conditional tier share priority 0 with the default tier', async () => {
    // Catalog convention: default tiers live at priority 0 and conditional
    // tiers order independently, also starting at 0. The partial unique index
    // only constrains conditional tiers against each other.
    const client = await createTestClient();
    try {
      const store = createDrizzleModelPricingStore({ db: createMetaDb(client) });
      const model = await store.upsert({
        organizationId: 'org_1',
        projectId: 'project_1',
        providerId: 'anthropic',
        modelId: 'claude-sonnet-4.5',
        pricingTiers: [
          {
            id: 'tier_default',
            name: 'Standard',
            isDefault: true,
            priority: 0,
            conditions: [],
            prices: { input: 0.003 },
          },
          {
            id: 'tier_context',
            name: 'Context >= 200001',
            isDefault: false,
            priority: 0,
            conditions: [{ usageDetailPattern: '^input_tokens$', operator: 'gte', value: 200001 }],
            prices: { input: 0.006 },
          },
        ],
      });

      expect(model.pricingTiers).toHaveLength(2);
      expect(model.pricingTiers.map((tier) => tier.priority)).toEqual([0, 0]);
    } finally {
      client.close();
    }
  });

  it('rejects conditional tiers with duplicate priorities', async () => {
    const client = await createTestClient();
    try {
      const store = createDrizzleModelPricingStore({ db: createMetaDb(client) });

      await expect(
        store.upsert({
          organizationId: 'org_1',
          projectId: 'project_1',
          providerId: 'alibaba',
          modelId: 'qwen3-coder',
          pricingTiers: [
            {
              id: 'tier_default',
              name: 'Standard',
              isDefault: true,
              priority: 0,
              conditions: [],
              prices: { input: 0.001 },
            },
            {
              id: 'tier_context_large',
              name: 'Context >= 128001',
              isDefault: false,
              priority: 1,
              conditions: [
                { usageDetailPattern: '^input_tokens$', operator: 'gte', value: 128001 },
              ],
              prices: { input: 0.0045 },
            },
            {
              id: 'tier_context_medium',
              name: 'Context >= 32001',
              isDefault: false,
              priority: 1,
              conditions: [{ usageDetailPattern: '^input_tokens$', operator: 'gte', value: 32001 }],
              prices: { input: 0.0027 },
            },
          ],
        }),
      ).rejects.toThrow('Conditional pricing tiers must have distinct priorities');
    } finally {
      client.close();
    }
  });
});

async function createTestClient(): Promise<Client> {
  const client = createClient({ url: 'file::memory:' });
  await client.executeMultiple(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE organizations (
      id TEXT PRIMARY KEY NOT NULL
    );
    CREATE TABLE projects (
      id TEXT PRIMARY KEY NOT NULL,
      org_id TEXT NOT NULL,
      UNIQUE (id, org_id),
      FOREIGN KEY (org_id) REFERENCES organizations(id)
    );
    CREATE TABLE model_pricing_definitions (
      id TEXT PRIMARY KEY NOT NULL,
      org_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      provider_id TEXT,
      model_id TEXT NOT NULL,
      normalized_model_id TEXT NOT NULL,
      source TEXT NOT NULL,
      base_model_price_id TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (org_id) REFERENCES organizations(id) ON UPDATE cascade ON DELETE cascade,
      FOREIGN KEY (project_id, org_id) REFERENCES projects(id, org_id)
        ON UPDATE cascade ON DELETE cascade
    );
    CREATE UNIQUE INDEX idx_model_pricing_definitions_project_provider_model_unique
      ON model_pricing_definitions (project_id, provider_id, normalized_model_id);
    CREATE TABLE model_pricing_tiers (
      id TEXT PRIMARY KEY NOT NULL,
      definition_id TEXT NOT NULL,
      name TEXT NOT NULL,
      is_default INTEGER DEFAULT 0 NOT NULL,
      priority INTEGER DEFAULT 0 NOT NULL,
      conditions_json TEXT DEFAULT '[]' NOT NULL,
      FOREIGN KEY (definition_id) REFERENCES model_pricing_definitions(id)
        ON UPDATE cascade ON DELETE cascade
    );
    CREATE UNIQUE INDEX idx_model_pricing_tiers_definition_priority
      ON model_pricing_tiers (definition_id, priority) WHERE is_default = 0;
    CREATE UNIQUE INDEX idx_model_pricing_tiers_definition_name
      ON model_pricing_tiers (definition_id, name);
    CREATE TABLE model_pricing_prices (
      id TEXT PRIMARY KEY NOT NULL,
      tier_id TEXT NOT NULL,
      usage_type TEXT NOT NULL,
      price_usd_nanos INTEGER NOT NULL,
      FOREIGN KEY (tier_id) REFERENCES model_pricing_tiers(id)
        ON UPDATE cascade ON DELETE cascade
    );
    CREATE UNIQUE INDEX idx_model_pricing_prices_tier_usage
      ON model_pricing_prices (tier_id, usage_type);
    INSERT INTO organizations (id) VALUES ('org_1');
    INSERT INTO projects (id, org_id) VALUES ('project_1', 'org_1');
  `);
  return client;
}
