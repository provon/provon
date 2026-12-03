import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createClient, type Client } from '@libsql/client';
import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BUILTIN_DIAGNOSTIC_RULES } from '@provon/diagnostics/rules/definitions';
import { createMetaDb } from '../db/meta-db.js';
import { DrizzleDiagnosticRuleStore } from './diagnostic-rule-store.js';

const projectId = 'project-1';

describe('DrizzleDiagnosticRuleStore', () => {
  let client: Client;
  let store: DrizzleDiagnosticRuleStore;
  let dbPath: string;

  beforeEach(async () => {
    dbPath = join(tmpdir(), `provon-diagnostic-rules-${randomUUID()}.db`);
    client = createClient({ url: `file:${dbPath}` });
    await createSchema(client);
    store = new DrizzleDiagnosticRuleStore(createMetaDb(client));
  });

  afterEach(() => {
    client.close();
    rmSync(dbPath, { force: true });
  });

  it('initializes fixed diagnostic rules', async () => {
    await store.ensureProject(projectId);
    await store.ensureProject(projectId);

    const rules = await store.listRules(projectId);
    expect(rules).toHaveLength(BUILTIN_DIAGNOSTIC_RULES.length);
    expect(rules.every((rule) => rule.status === 'enabled')).toBe(true);
    expect(rules.map((rule) => rule.key)).toEqual(
      BUILTIN_DIAGNOSTIC_RULES.map((definition) => definition.key),
    );
  });

  it('updates controlled configuration directly on the project rule', async () => {
    await store.ensureProject(projectId);
    const [rule] = await store.listRules(projectId);

    const updated = await store.updateRuleConfiguration(projectId, rule!.id, {
      configuration: {
        keywords: ['timeout', 'Timeout', 'payment failed'],
        minSignalScore: 0.4,
        minDiagnosticConfidence: 0.7,
        reviewModel: 'frontier-judge',
      },
    });

    expect(updated?.configuration).toEqual({
      keywords: ['timeout', 'payment failed'],
      minSignalScore: 0.4,
      minDiagnosticConfidence: 0.7,
      reviewerDiscoveryPolicy: 'candidates_only',
      reviewModel: 'frontier-judge',
      signalOverrides: {},
      lexicon: {},
      detectorSettings: {},
    });
  });

  it('persists reviewerDiscoveryPolicy "whole_trajectory" on the round trip', async () => {
    await store.ensureProject(projectId);
    const [rule] = await store.listRules(projectId);

    await store.updateRuleConfiguration(projectId, rule!.id, {
      configuration: {
        keywords: ['timeout'],
        minSignalScore: 0.5,
        minDiagnosticConfidence: 0.6,
        reviewModel: 'frontier-judge',
        reviewerDiscoveryPolicy: 'whole_trajectory',
      },
    });

    const reloaded = await store.getRule(projectId, rule!.id);
    expect(reloaded?.configuration.reviewerDiscoveryPolicy).toBe('whole_trajectory');
  });
});

async function createSchema(client: Client): Promise<void> {
  await client.executeMultiple(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE projects (
      id TEXT PRIMARY KEY NOT NULL,
      org_id TEXT NOT NULL,
      deleted_at INTEGER
    );
    INSERT INTO projects (id, org_id) VALUES ('project-1', 'org-1');

    CREATE TABLE diagnostic_rules (
      project_id TEXT NOT NULL,
      id TEXT NOT NULL,
      rule_key TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'enabled',
      configuration_json TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (project_id, id),
      UNIQUE (project_id, rule_key),
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );
  `);
}
