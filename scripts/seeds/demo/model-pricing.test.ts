import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@libsql/client';
import { createMetaDb, metaSchema } from '@provon/meta-store/db/meta-db';
import { describe, expect, it } from 'vitest';
import { applyMetaDbMigrations } from '../../../services/node-server/src/platform/libsql/migrations/meta.js';
import { seedWorkspace } from './meta.js';
import { seedModelPricing, seedModelPricingProfileIds } from './model-pricing.js';

describe('seedModelPricing', () => {
  it('materializes project overrides on top of the catalog defaults', () => {
    return (async () => {
      const directory = await mkdtemp(join(tmpdir(), 'provon-demo-pricing-'));
      const client = createClient({ url: `file:${join(directory, 'meta.db')}` });
      const db = createMetaDb(client);
      const organizationId = 'org_demo_pricing';
      const projectId = 'pro_demo_pricing';
      const anchorMs = Date.UTC(2026, 9, 10, 0, 0, 0);
      try {
        await applyMetaDbMigrations(client);
        await seedWorkspace(db, organizationId, projectId);

        const result = await seedModelPricing(db, organizationId, projectId, anchorMs);
        expect(result.definitions).toBe(4);

        const definitions = await db.select().from(metaSchema.modelPricingDefinitions);
        expect(definitions).toHaveLength(4);
        const profileIds = seedModelPricingProfileIds(projectId);
        expect(new Set(definitions.map((row) => row.id))).toEqual(
          new Set(Object.values(profileIds)),
        );

        for (const definition of definitions) {
          expect(definition.source).toBe('project_override');
          expect(definition.baseModelPriceId).toBeTruthy();
          expect(definition.normalizedModelId).toBe(
            definition.normalizedModelId.trim().toLowerCase(),
          );
        }

        const tiers = await db.select().from(metaSchema.modelPricingTiers);
        const prices = await db.select().from(metaSchema.modelPricingPrices);
        expect(tiers.length).toBeGreaterThan(0);
        expect(prices.length).toBeGreaterThan(0);
        // Every price belongs to one of the seeded tiers and is non-negative.
        const tierIds = new Set(tiers.map((tier) => tier.id));
        for (const price of prices) {
          expect(tierIds.has(price.tierId)).toBe(true);
          expect(price.priceUsdNanos).toBeGreaterThanOrEqual(0);
        }
      } finally {
        client.close();
        await rm(directory, { recursive: true, force: true });
      }
    })();
  });
});
