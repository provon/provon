import { and, asc, eq, sql } from 'drizzle-orm';
import {
  RuleRevisionConflictError,
  type Rule,
  type RuleFamilySettings,
  type RuleStore,
  type RuleStoreFilter,
  type StoredRule,
} from '@provon/rules';
import type { RulesDb } from '../db/scopes.js';
import { ruleFamilySettings, rules } from '../schema/rules.js';

type RuleRow = typeof rules.$inferSelect;

/** Cloudflare D1 caps a single statement at 100 bound parameters. */
const MAX_BOUND_PARAMETERS = 100;

/**
 * Drizzle adapter over the unified `rules` and `rule_family_settings` tables.
 * Rules are organization-scoped: one rule set applies to every project in the
 * organization. It is driver-neutral: the same implementation runs on Node
 * libSQL and Cloudflare D1 because it only uses the sqlite-core query builder.
 */
export class DrizzleRuleStore implements RuleStore {
  constructor(private readonly db: RulesDb) {}

  async listRules(orgId: string, filter: RuleStoreFilter = {}): Promise<StoredRule[]> {
    const conditions = [eq(rules.orgId, orgId)];
    if (filter.owner !== undefined) conditions.push(eq(rules.owner, filter.owner));
    if (filter.enabled !== undefined) conditions.push(eq(rules.enabled, filter.enabled));

    const rows = await this.db
      .select()
      .from(rules)
      .where(and(...conditions))
      .orderBy(asc(rules.createdAt), asc(rules.ruleKey));
    return rows.map(rowToStored);
  }

  async getRule(orgId: string, ruleId: string): Promise<StoredRule | null> {
    const row = await this.db
      .select()
      .from(rules)
      .where(and(eq(rules.orgId, orgId), eq(rules.id, ruleId)))
      .limit(1)
      .get();
    return row ? rowToStored(row) : null;
  }

  async getRuleByKey(orgId: string, owner: string, ruleKey: string): Promise<StoredRule | null> {
    const row = await this.db
      .select()
      .from(rules)
      .where(and(eq(rules.orgId, orgId), eq(rules.owner, owner), eq(rules.ruleKey, ruleKey)))
      .limit(1)
      .get();
    return row ? rowToStored(row) : null;
  }

  async ensureRules(orgId: string, seeded: readonly StoredRule[]): Promise<void> {
    if (seeded.length === 0) return;
    const now = Date.now();
    const rows = seeded.map((stored) => ({
      id: stored.rule.id,
      orgId,
      owner: stored.owner,
      bindingId: stored.bindingId,
      ruleKey: naturalKey(stored),
      enabled: stored.rule.enabled,
      revision: stored.revision,
      ruleJson: stored.rule,
      createdAt: stored.createdAt || now,
      updatedAt: stored.updatedAt || now,
    }));
    // Seeding the builtin set exceeds D1's per-statement bound-parameter cap, so
    // insert in batches sized from the row's column count. The insert is
    // idempotent (ON CONFLICT DO NOTHING), so partial progress stays retryable.
    const columnsPerRow = Object.keys(rows[0]!).length;
    const batchSize = Math.max(1, Math.floor(MAX_BOUND_PARAMETERS / columnsPerRow));
    for (let start = 0; start < rows.length; start += batchSize) {
      await this.db
        .insert(rules)
        .values(rows.slice(start, start + batchSize))
        .onConflictDoNothing();
    }
  }

  async updateRule(
    orgId: string,
    ruleId: string,
    rule: Rule,
    options: { expectedRevision?: number } = {},
  ): Promise<StoredRule | null> {
    const expectedRevision = options.expectedRevision;
    const updatedAt = Date.now();
    // The revision guard is part of the UPDATE predicate and the increment is
    // evaluated in SQL, so concurrent writers are serialized by SQLite: a
    // stale expected revision matches zero rows instead of both passing a
    // read-then-write check.
    const conditions = [eq(rules.orgId, orgId), eq(rules.id, ruleId)];
    if (expectedRevision !== undefined) conditions.push(eq(rules.revision, expectedRevision));

    const result = await this.db
      .update(rules)
      .set({
        ruleJson: rule,
        enabled: rule.enabled,
        revision: sql`revision + 1`,
        updatedAt,
      })
      .where(and(...conditions));

    if (affectedRowCount(result) === 0) {
      const current = await this.getRule(orgId, ruleId);
      if (!current) return null;
      if (expectedRevision !== undefined) {
        throw new RuleRevisionConflictError(expectedRevision, current.revision);
      }
      return null;
    }

    return this.getRule(orgId, ruleId);
  }

  async deleteRule(orgId: string, ruleId: string): Promise<boolean> {
    const result = await this.db
      .delete(rules)
      .where(and(eq(rules.orgId, orgId), eq(rules.id, ruleId)));
    return affectedRowCount(result) > 0;
  }

  async listFamilySettings(orgId: string): Promise<Record<string, RuleFamilySettings>> {
    const rows = await this.db
      .select()
      .from(ruleFamilySettings)
      .where(eq(ruleFamilySettings.orgId, orgId));
    const result: Record<string, RuleFamilySettings> = {};
    for (const row of rows) result[row.owner] = row.settingsJson;
    return result;
  }

  async getFamilySettings(orgId: string, owner: string): Promise<RuleFamilySettings | null> {
    const row = await this.db
      .select()
      .from(ruleFamilySettings)
      .where(and(eq(ruleFamilySettings.orgId, orgId), eq(ruleFamilySettings.owner, owner)))
      .limit(1)
      .get();
    return row ? row.settingsJson : null;
  }

  async putFamilySettings(
    orgId: string,
    owner: string,
    settings: RuleFamilySettings,
  ): Promise<RuleFamilySettings> {
    const now = Date.now();
    await this.db
      .insert(ruleFamilySettings)
      .values({ orgId, owner, settingsJson: settings, createdAt: now, updatedAt: now })
      .onConflictDoUpdate({
        target: [ruleFamilySettings.orgId, ruleFamilySettings.owner],
        set: { settingsJson: settings, updatedAt: now },
      });
    return settings;
  }

  async ensureFamilySettings(
    orgId: string,
    settings: Readonly<Record<string, RuleFamilySettings>>,
  ): Promise<void> {
    const owners = Object.keys(settings);
    if (owners.length === 0) return;
    const now = Date.now();
    await this.db
      .insert(ruleFamilySettings)
      .values(
        owners.map((owner) => ({
          orgId,
          owner,
          settingsJson: settings[owner]!,
          createdAt: now,
          updatedAt: now,
        })),
      )
      .onConflictDoNothing();
  }
}

function naturalKey(stored: StoredRule): string {
  return stored.rule.key ?? stored.rule.id;
}

/**
 * Normalizes the affected-row count across the two drivers Drizzle supports:
 * libSQL resolves run results with `rowsAffected`, D1 with `meta.changes`.
 */
function affectedRowCount(result: unknown): number {
  if (!result || typeof result !== 'object') return 0;
  const record = result as { rowsAffected?: unknown; meta?: { changes?: unknown } };
  if (typeof record.rowsAffected === 'number') return record.rowsAffected;
  if (typeof record.meta?.changes === 'number') return record.meta.changes;
  return 0;
}

function rowToStored(row: RuleRow): StoredRule {
  return {
    owner: row.owner,
    bindingId: row.bindingId,
    rule: row.ruleJson,
    revision: row.revision,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
