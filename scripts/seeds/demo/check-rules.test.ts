import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@libsql/client';
import { createMetaDb } from '@provon/meta-store/db/meta-db';
import { DrizzleRuleStore } from '@provon/meta-store/rules/rule-store';
import { CHECKS_OWNER } from '@provon/checks/rules/projection';
import { describe, expect, it } from 'vitest';
import { applyMetaDbMigrations } from '../../../services/node-server/src/platform/libsql/migrations/meta.js';
import { seedWorkspace } from './meta.js';
import { seedCheckRules } from './check-rules.js';

describe('seedCheckRules', () => {
  it('seeds built-in check rules and applies the terminology customization', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'provon-demo-check-rules-'));
    const client = createClient({ url: `file:${join(directory, 'meta.db')}` });
    const db = createMetaDb(client);
    const organizationId = 'org_demo_check_rules';
    const projectId = 'pro_demo_check_rules';

    try {
      await applyMetaDbMigrations(client);
      await seedWorkspace(db, organizationId, projectId);
      await expect(seedCheckRules(db, projectId)).resolves.toBe(5);

      const rules = await new DrizzleRuleStore(db).listRules(projectId, { owner: CHECKS_OWNER });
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
