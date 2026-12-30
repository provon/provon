import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { RuleRevisionConflictError, type Rule, type StoredRule } from '@provon/rules';
import { DrizzleRuleStore } from '@provon/meta-store/rules/rule-store';
import { createWorkerMetaDb } from './meta-db.js';

/**
 * Optimistic revision guard on REAL workerd + D1 (binding PROVON_META_DB).
 *
 * The libSQL suite covers the `rowsAffected` result shape; Drizzle's D1
 * session resolves the same UPDATE builder with `meta.changes` instead. This
 * suite drives the store's public interface against miniflare D1 so a change
 * to that driver result shape (or to the predicate update) cannot silently
 * turn the atomic revision guard into a read-then-write check.
 *
 * Every test mints its own organization/project/rule ids; rows are never shared.
 */

const NOW = 1_800_000_000_000;

function uniq(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '')}`;
}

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

function makeStored(rule: Rule = makeRule()): StoredRule {
  return {
    owner: 'guardrails',
    bindingId: 'guardrail-gate',
    rule,
    revision: 1,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

async function seedProject(): Promise<string> {
  const client = env.PROVON_META_DB;
  const orgId = uniq('org');
  const projectId = uniq('proj');
  const now = Date.now();
  await client
    .prepare(
      `INSERT INTO organizations (id, slug, name, kind, created_at, updated_at)
       VALUES (?, ?, ?, 'standard', ?, ?)`,
    )
    .bind(orgId, uniq('slug'), 'Rule Store D1 Test', now, now)
    .run();
  await client
    .prepare(
      `INSERT INTO projects (id, org_id, slug, name, created_at, updated_at)
       VALUES (?, ?, ?, 'Rule Store D1 Test', ?, ?)`,
    )
    .bind(projectId, orgId, uniq('pslug'), now, now)
    .run();
  return projectId;
}

function store(): DrizzleRuleStore {
  return new DrizzleRuleStore(createWorkerMetaDb(env));
}

describe('DrizzleRuleStore revision guard on D1', () => {
  it('uses meta.changes to accept the current revision and reject a stale one', async () => {
    const projectId = await seedProject();
    const ruleId = uniq('rule');
    const key = uniq('key');
    const rules = store();
    await rules.ensureRules(projectId, [makeStored(makeRule({ id: ruleId, key, enabled: true }))]);

    const updated = await rules.updateRule(
      projectId,
      ruleId,
      makeRule({ id: ruleId, key, enabled: false }),
      { expectedRevision: 1 },
    );
    // A successful predicate UPDATE reports meta.changes = 1 on D1; reading it
    // as zero would make even the winning write throw a conflict.
    expect(updated?.revision).toBe(2);
    expect(updated?.rule.enabled).toBe(false);

    await expect(
      rules.updateRule(projectId, ruleId, makeRule({ id: ruleId, key, enabled: true }), {
        expectedRevision: 1,
      }),
    ).rejects.toMatchObject({
      name: 'RuleRevisionConflictError',
      expectedRevision: 1,
      currentRevision: 2,
    } satisfies Partial<RuleRevisionConflictError>);

    const latest = await rules.getRule(projectId, ruleId);
    expect(latest?.revision).toBe(2);
    expect(latest?.rule.enabled).toBe(false);
  });

  it('returns null when the predicate matches no rule', async () => {
    const projectId = await seedProject();
    await expect(
      store().updateRule(projectId, uniq('missing'), makeRule(), { expectedRevision: 1 }),
    ).resolves.toBeNull();
  });
});

describe('DrizzleRuleStore ensureRules on D1', () => {
  it('seeds a builtin-sized rule set without exceeding the bound-parameter limit', async () => {
    const projectId = await seedProject();
    const rules = store();
    // 23 rules bind 230 parameters; one statement would overflow D1's 100-parameter cap.
    const seeded = Array.from({ length: 23 }, () =>
      makeStored(makeRule({ id: uniq('rule'), key: uniq('key') })),
    );
    await rules.ensureRules(projectId, seeded);
    expect(await rules.listRules(projectId)).toHaveLength(seeded.length);
  });
});
