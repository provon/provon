import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@libsql/client';
import { createMetaDb } from '@provon/meta-store/db/meta-db';
import { DrizzleRuleStore } from '@provon/meta-store/rules/rule-store';
import { GUIDE_OWNER } from '@provon/guides/projection';
import { describe, expect, it } from 'vitest';
import { applyMetaDbMigrations } from '../../../services/node-server/src/platform/libsql/migrations/meta.js';
import { seedWorkspace } from './meta.js';
import { seedGuides } from './guides.js';

describe('seedGuides', () => {
  it('seeds built-in guides and applies the terminology customization', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'provon-demo-guides-'));
    const client = createClient({ url: `file:${join(directory, 'meta.db')}` });
    const db = createMetaDb(client);
    const organizationId = 'org_demo_guides';
    const projectId = 'pro_demo_guides';

    try {
      await applyMetaDbMigrations(client);
      await seedWorkspace(db, organizationId, projectId);
      await expect(seedGuides(db, organizationId)).resolves.toBe(5);

      const rules = await new DrizzleRuleStore(db).listRules(organizationId, {
        owner: GUIDE_OWNER,
      });
      expect(rules).toHaveLength(5);
      const terminology = rules.find((entry) => entry.rule.key === 'docs-terminology');
      expect(terminology).toBeDefined();
      const config = terminology!.rule.evaluators[0]?.params?.['configuration'] as {
        terms?: unknown;
      };
      expect(config.terms).toEqual([{ prefer: 'Provon', avoid: ['provon app'] }]);
    } finally {
      client.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
});
