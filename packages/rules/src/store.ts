import type { Rule, RuleFamilySettings, StoredRule } from './rule.js';

/** Filter for listing stored rules. Every field is optional. */
export interface RuleStoreFilter {
  owner?: string;
  enabled?: boolean;
}

/**
 * Persistence port for the unified rule set. The neutral contract package owns
 * only this shape; a concrete Drizzle adapter lives in the metadata store and
 * the composition root wires it. The store knows nothing about which built-in
 * rules exist: the assembly layer builds {@link StoredRule} seeds.
 */
export interface RuleStore {
  listRules(projectId: string, filter?: RuleStoreFilter): Promise<StoredRule[]>;
  getRule(projectId: string, ruleId: string): Promise<StoredRule | null>;
  getRuleByKey(projectId: string, owner: string, ruleKey: string): Promise<StoredRule | null>;

  /**
   * Inserts assembled rules that are absent by natural key
   * (`project + owner + rule.key`). Existing rows — including edited ones — are
   * never overwritten, so repeated first-touch seeding is idempotent.
   */
  ensureRules(projectId: string, rules: readonly StoredRule[]): Promise<void>;

  /**
   * Replaces the embedded statement of an existing rule and increments its
   * revision. Ownership labels are immutable. When `expectedRevision` is set it
   * must equal the stored revision; otherwise {@link RuleRevisionConflictError}
   * is thrown. Returns `null` when the rule does not exist.
   */
  updateRule(
    projectId: string,
    ruleId: string,
    rule: Rule,
    options?: { expectedRevision?: number },
  ): Promise<StoredRule | null>;

  /** Deletes a stored rule by id. Returns false when no row matched. */
  deleteRule(projectId: string, ruleId: string): Promise<boolean>;

  listFamilySettings(projectId: string): Promise<Record<string, RuleFamilySettings>>;
  getFamilySettings(projectId: string, owner: string): Promise<RuleFamilySettings | null>;
  putFamilySettings(
    projectId: string,
    owner: string,
    settings: RuleFamilySettings,
  ): Promise<RuleFamilySettings>;
  /** Inserts family settings only where absent; existing documents are kept. */
  ensureFamilySettings(
    projectId: string,
    settings: Readonly<Record<string, RuleFamilySettings>>,
  ): Promise<void>;
}

/** Raised when an optimistic revision guard does not match the stored revision. */
export class RuleRevisionConflictError extends Error {
  readonly expectedRevision: number;
  readonly currentRevision: number;

  constructor(expectedRevision: number, currentRevision: number) {
    super(
      `Rule revision conflict: expected revision ${expectedRevision}, stored revision ${currentRevision}`,
    );
    this.name = 'RuleRevisionConflictError';
    this.expectedRevision = expectedRevision;
    this.currentRevision = currentRevision;
  }
}
