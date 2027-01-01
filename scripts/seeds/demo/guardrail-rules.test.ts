import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@libsql/client';
import { canonicalToGuardrailRule, ENFORCE_OWNER } from '@provon/guardrails/rule-projection';
import { createMetaDb } from '@provon/meta-store/db/meta-db';
import { DrizzleRuleStore } from '@provon/meta-store/rules/rule-store';
import { describe, expect, it } from 'vitest';
import { applyMetaDbMigrations } from '../../../services/node-server/src/platform/libsql/migrations/meta.js';
import { seedWorkspace } from './meta.js';
import { seedGuardrailRules } from './guardrail-rules.js';

describe('guardrail rule seed', () => {
  it('provisions every catalog plugin and applies the demo customizations', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'provon-demo-guardrails-'));
    const client = createClient({ url: `file:${join(directory, 'meta.db')}` });
    const db = createMetaDb(client);
    const organizationId = 'org_demo_guardrails';
    const projectId = 'pro_demo_guardrails';

    try {
      await applyMetaDbMigrations(client);
      await seedWorkspace(db, organizationId, projectId);

      const count = await seedGuardrailRules(db, organizationId);
      expect(count).toBe(17);

      const stored = await new DrizzleRuleStore(db).listRules(organizationId, {
        owner: ENFORCE_OWNER,
      });
      const rules = stored.map((entry) => canonicalToGuardrailRule(entry.rule));
      expect(rules).toHaveLength(17);
      const byId = new Map(rules.map((rule) => [rule.id, rule]));

      const pii = byId.get('provon.guard.pii');
      expect(pii?.enabled).toBe(true);
      expect(pii?.priority).toBe(600);
      expect(pii?.config?.action).toBe('transform');

      const actionAuth = byId.get('provon.guard.action-authorization');
      expect(actionAuth?.config?.action).toBe('audit');

      const denylist = byId.get('provon.guard.tool-call-denylist');
      expect(denylist?.config?.rules).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: 'baseline.shell-catastrophic', op: 'shell_dangerous' }),
        ]),
      );

      // The four rules without demo customization stay disabled at defaults.
      for (const id of [
        'provon.guard.semantic',
        'provon.guard.content-safety',
        'provon.guard.structured-output',
        'provon.guard.tool-arguments',
      ]) {
        expect(byId.get(id)?.enabled, id).toBe(false);
      }

      const family = await new DrizzleRuleStore(db).getFamilySettings(
        organizationId,
        ENFORCE_OWNER,
      );
      // Project-wide mode was removed; enforcement lives on rule enabled/action.
      expect(family?.globalMode).toBeUndefined();
    } finally {
      client.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
});
