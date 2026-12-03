import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@libsql/client';
import { createMetaDb, metaSchema } from '@provon/meta-store/db/meta-db';
import { describe, expect, it } from 'vitest';
import { applyMetaDbMigrations } from '../../../services/node-server/src/platform/libsql/migrations/meta.js';
import { seedDemoApiKey, seedTestAccount, seedWorkspace } from './meta.js';
import { seedGatewayUsageLimits } from './gateway-usage-limits.js';

describe('seedGatewayUsageLimits', () => {
  it('writes policies whose columns satisfy the usage-policy invariants', () => {
    return (async () => {
      const directory = await mkdtemp(join(tmpdir(), 'provon-demo-usage-limits-'));
      const client = createClient({ url: `file:${join(directory, 'meta.db')}` });
      const db = createMetaDb(client);
      const organizationId = 'org_demo_usage';
      const projectId = 'pro_demo_usage';
      const anchorMs = Date.UTC(2026, 9, 10, 0, 0, 0);
      try {
        await applyMetaDbMigrations(client);
        await seedWorkspace(db, organizationId, projectId);
        // The api_key-scoped policies reference the demo API key, so the key
        // (and the owner user it is created by) must exist first.
        await seedTestAccount(db, organizationId, [projectId]);
        await seedDemoApiKey(db, organizationId, projectId);

        const result = await seedGatewayUsageLimits(db, organizationId, projectId, anchorMs);
        expect(result).toEqual({ policies: 4 });

        const policies = await db.select().from(metaSchema.gatewayUsagePolicies);
        expect(policies).toHaveLength(4);

        for (const policy of policies) {
          expect(policy.deletedAt).toBeNull();
          // limitCheck invariant: cost policies use nanos; rate policies use units.
          if (policy.metric === 'cost_usd') {
            expect(policy.limitUsdNanos).not.toBeNull();
            expect(policy.limitUnits).toBeNull();
          } else {
            expect(policy.limitUnits).not.toBeNull();
            expect(policy.limitUsdNanos).toBeNull();
          }
          // customWindowCheck invariant.
          if (policy.windowPolicy === 'custom') {
            expect(policy.customWindowSeconds).not.toBeNull();
          } else {
            expect(policy.customWindowSeconds).toBeNull();
          }
        }

        const costBudgets = policies.filter((policy) => policy.metric === 'cost_usd');
        expect(costBudgets).toHaveLength(2);
        const monthly = costBudgets.find((policy) => policy.windowPolicy === 'month');
        expect(monthly?.limitUsdNanos).toBe(125_000_000_000);
        const custom = costBudgets.find((policy) => policy.windowPolicy === 'custom');
        expect(custom?.customWindowSeconds).toBe(3 * 24 * 60 * 60);

        const modelScoped = policies.find((policy) => policy.model === 'gpt-6.2-sol');
        expect(modelScoped?.model).toBe('gpt-6.2-sol');
        expect(modelScoped?.metric).toBe('tokens');
      } finally {
        client.close();
        await rm(directory, { recursive: true, force: true });
      }
    })();
  });
});
