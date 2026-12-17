import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@libsql/client';
import { canonicalToDiagnosticRule, DIAGNOSIS_OWNER } from '@provon/diagnostics/rules/projection';
import { createMetaDb } from '@provon/meta-store/db/meta-db';
import { DrizzleRuleStore } from '@provon/meta-store/rules/rule-store';
import { describe, expect, it } from 'vitest';
import { applyMetaDbMigrations } from '../../../services/node-server/src/platform/libsql/migrations/meta.js';
import { seedWorkspace } from './meta.js';
import { seedDiagnosticRules } from './diagnostic-rules.js';

describe('diagnostic rule seed', () => {
  it('seeds builtin rules with operator customizations', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'provon-demo-config-'));
    const client = createClient({ url: `file:${join(directory, 'meta.db')}` });
    const db = createMetaDb(client);
    const organizationId = 'org_demo_config';
    const projectId = 'pro_demo_config';

    try {
      await applyMetaDbMigrations(client);
      await seedWorkspace(db, organizationId, projectId);

      const ruleCount = await seedDiagnosticRules(db, projectId);
      expect(ruleCount).toBe(5);

      const stored = await new DrizzleRuleStore(db).listRules(projectId, {
        owner: DIAGNOSIS_OWNER,
      });
      const rules = stored.map((entry) => canonicalToDiagnosticRule(entry.rule));
      const byKey = new Map(rules.map((rule) => [rule.key, rule]));
      // tool-correctness tuned: lower signal floor + loop severity override.
      expect(byKey.get('tool-correctness')?.configuration.minSignalScore).toBe(0.18);
      expect(byKey.get('tool-correctness')?.configuration.signalOverrides).toHaveProperty(
        'repetition-no-progress',
      );
      // answer-grounding paused while precision is tuned.
      expect(byKey.get('answer-grounding')?.status).toBe('disabled');
      // The rest stay enabled.
      expect(byKey.get('safety')?.status).toBe('enabled');
    } finally {
      client.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
});
