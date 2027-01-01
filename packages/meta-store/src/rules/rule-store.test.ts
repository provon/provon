import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient, type Client } from '@libsql/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  RuleRevisionConflictError,
  type Rule,
  type RuleFamilySettings,
  type StoredRule,
} from '@provon/rules';
import { createMetaDb } from '../db/meta-db.js';
import { DrizzleRuleStore } from './rule-store.js';

const orgA = 'org-a';
const orgB = 'org-b';

function makeRule(overrides: Partial<Rule> = {}): Rule {
  return {
    id: 'rule-1',
    key: 'sample-key',
    enabled: true,
    trigger: 'conversation_settled',
    evaluators: [{ kind: 'deterministic', detector: 'sample' }],
    adjudication: { failPolicy: 'closed', minConfidence: 0.5 },
    actions: [{ verb: 'record', target: 'telemetry' }],
    ...overrides,
  };
}

function makeStored(overrides: Partial<StoredRule> = {}): StoredRule {
  const now = 1_700_000_000_000;
  return {
    owner: 'guide',
    bindingId: 'guide-context',
    rule: makeRule(),
    revision: 1,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('DrizzleRuleStore', () => {
  let client: Client;
  let store: DrizzleRuleStore;
  let dbPath: string;

  beforeEach(async () => {
    dbPath = join(tmpdir(), `provon-rule-store-${randomUUID()}.db`);
    client = createClient({ url: `file:${dbPath}` });
    await createSchema(client);
    store = new DrizzleRuleStore(createMetaDb(client));
  });

  afterEach(() => {
    client.close();
    rmSync(dbPath, { force: true });
  });

  it('inserts and reads rules with their full statement', async () => {
    await store.ensureRules(orgA, [makeStored()]);
    const list = await store.listRules(orgA);
    expect(list).toHaveLength(1);
    expect(list[0]?.rule.key).toBe('sample-key');
    expect(list[0]?.rule.adjudication.minConfidence).toBe(0.5);
    expect(await store.getRule(orgA, 'rule-1')).not.toBeNull();
    expect(await store.getRuleByKey(orgA, 'guide', 'sample-key')).not.toBeNull();
  });

  it('seeds more rules than one D1 statement can bind', async () => {
    const seeded = Array.from({ length: 23 }, (_, index) =>
      makeStored({ rule: makeRule({ id: `rule-${index}`, key: `key-${index}` }) }),
    );
    await store.ensureRules(orgA, seeded);
    expect(await store.listRules(orgA)).toHaveLength(seeded.length);
  });

  it('keeps organizations isolated', async () => {
    await store.ensureRules(orgA, [makeStored()]);
    expect(await store.listRules(orgB)).toEqual([]);
    expect(await store.getRule(orgB, 'rule-1')).toBeNull();
    expect(await store.getRuleByKey(orgB, 'guide', 'sample-key')).toBeNull();
  });

  it('makes ensureRules idempotent on the natural key and keeps edits', async () => {
    await store.ensureRules(orgA, [makeStored()]);
    const edited = makeRule({ enabled: false });
    await store.updateRule(orgA, 'rule-1', edited);

    await store.ensureRules(orgA, [makeStored()]);
    const list = await store.listRules(orgA);
    expect(list).toHaveLength(1);
    expect(list[0]?.rule.enabled).toBe(false);
    expect(list[0]?.revision).toBe(2);
  });

  it('increments revision on update and enforces optimistic concurrency', async () => {
    await store.ensureRules(orgA, [makeStored()]);
    const updated = await store.updateRule(orgA, 'rule-1', makeRule({ enabled: false }), {
      expectedRevision: 1,
    });
    expect(updated?.revision).toBe(2);

    await expect(
      store.updateRule(orgA, 'rule-1', makeRule({ enabled: true }), {
        expectedRevision: 1,
      }),
    ).rejects.toBeInstanceOf(RuleRevisionConflictError);

    const latest = await store.getRule(orgA, 'rule-1');
    expect(latest?.revision).toBe(2);
    expect(latest?.rule.enabled).toBe(false);
  });

  it('returns null when updating a missing rule', async () => {
    expect(await store.updateRule(orgA, 'missing', makeRule())).toBeNull();
  });

  it('deletes a rule by organization and id', async () => {
    await store.ensureRules(orgA, [makeStored()]);
    expect(await store.deleteRule(orgA, 'missing')).toBe(false);
    expect(await store.deleteRule(orgB, 'rule-1')).toBe(false);
    expect(await store.deleteRule(orgA, 'rule-1')).toBe(true);
    expect(await store.getRule(orgA, 'rule-1')).toBeNull();
    expect(await store.deleteRule(orgA, 'rule-1')).toBe(false);
  });

  it('serializes concurrent updates carrying the same revision so only one wins', async () => {
    await store.ensureRules(orgA, [makeStored()]);
    const results = await Promise.allSettled([
      store.updateRule(orgA, 'rule-1', makeRule({ enabled: false }), {
        expectedRevision: 1,
      }),
      store.updateRule(orgA, 'rule-1', makeRule({ enabled: true }), {
        expectedRevision: 1,
      }),
    ]);

    const fulfilled = results.filter(
      (result): result is PromiseFulfilledResult<StoredRule | null> =>
        result.status === 'fulfilled',
    );
    const rejected = results.filter(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    );
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.reason).toBeInstanceOf(RuleRevisionConflictError);

    const latest = await store.getRule(orgA, 'rule-1');
    expect(latest?.revision).toBe(2);
  });

  it('filters by owner and enabled', async () => {
    await store.ensureRules(orgA, [
      makeStored({ owner: 'enforce', bindingId: 'enforce-gate' }),
      makeStored({
        owner: 'guide',
        rule: makeRule({ id: 'rule-2', key: 'diag-2', enabled: false }),
      }),
    ]);
    expect(await store.listRules(orgA, { owner: 'enforce' })).toHaveLength(1);
    expect(await store.listRules(orgA, { enabled: false })).toHaveLength(1);
    expect(await store.listRules(orgA, { enabled: true })).toHaveLength(1);
  });

  it('persists and updates family settings', async () => {
    const settings: RuleFamilySettings = {
      globalMode: 'enforce',
      failurePolicy: 'ask',
      extensions: { parallelChecks: true },
    };
    expect(await store.getFamilySettings(orgA, 'enforce')).toBeNull();
    await store.putFamilySettings(orgA, 'enforce', settings);
    expect(await store.getFamilySettings(orgA, 'enforce')).toEqual(settings);

    await store.putFamilySettings(orgA, 'enforce', { globalMode: 'audit' });
    expect(await store.getFamilySettings(orgA, 'enforce')).toEqual({
      globalMode: 'audit',
    });

    await store.ensureFamilySettings(orgA, {
      enforce: settings,
      guide: { scheduling: { enabled: true } },
    });
    const all = await store.listFamilySettings(orgA);
    expect(all.guide).toEqual({ scheduling: { enabled: true } });
    // Existing enforce document is not overwritten by ensure.
    expect(all.enforce).toEqual({ globalMode: 'audit' });
  });
});

async function createSchema(client: Client): Promise<void> {
  await client.executeMultiple(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE organizations (
      id TEXT PRIMARY KEY NOT NULL
    );
    INSERT INTO organizations (id) VALUES ('org-a');
    INSERT INTO organizations (id) VALUES ('org-b');

    CREATE TABLE rules (
      id TEXT NOT NULL,
      org_id TEXT NOT NULL,
      owner TEXT NOT NULL,
      binding_id TEXT NOT NULL,
      rule_key TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      revision INTEGER NOT NULL DEFAULT 1,
      rule_json TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (org_id, id),
      UNIQUE (org_id, owner, rule_key),
      FOREIGN KEY (org_id) REFERENCES organizations(id) ON DELETE CASCADE
    );
    CREATE INDEX idx_rules_org_owner ON rules (org_id, owner);

    CREATE TABLE rule_family_settings (
      org_id TEXT NOT NULL,
      owner TEXT NOT NULL,
      settings_json TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (org_id, owner),
      FOREIGN KEY (org_id) REFERENCES organizations(id) ON DELETE CASCADE
    );
  `);
}
