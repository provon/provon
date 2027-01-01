import type { Component } from 'svelte';
import ShieldCheck from '@lucide/svelte/icons/shield-check';
import ScanSearch from '@lucide/svelte/icons/scan-search';
import Brain from '@lucide/svelte/icons/brain';
import Lock from '@lucide/svelte/icons/lock';
import Wrench from '@lucide/svelte/icons/wrench';
import MessageSquareWarning from '@lucide/svelte/icons/message-square-warning';
import ClipboardCheck from '@lucide/svelte/icons/clipboard-check';
import Gauge from '@lucide/svelte/icons/gauge';
import {
  guardrailPluginIds,
  guardrailRules,
  type GuardrailRuleDef,
  type GuardrailRuleId,
  type ParamField,
} from '../guardrails/guardrail-rules';
import type { GuardrailRule } from '@provon/guardrails/types';
import { defaultGuideConfiguration, type Guide, type GuideKey } from '@provon/guides/definitions';
import { type MemoryRule } from '@provon/memory';

/**
 * The three rule families name the guarantee the platform provides: Enforce
 * runs synchronously on the request/tool path, Guide is delivered to agents
 * as context, and Learn extracts project memory after conversations settle.
 */
export type RuleFamily = 'enforce' | 'guide' | 'learn';

/**
 * The one visual code for a rule family, rendered on every card's main tile
 * and on the filter tabs. Individual rules do not carry their own glyph on
 * the Rules section; the tile tint still encodes the rule's current action.
 * The product-wide vocabulary is shield for enforce, scan for guide, and
 * brain for learn.
 */
export type RuleFamilyIconComponent = Component<{
  class?: string;
  'aria-hidden'?: boolean | 'true' | 'false';
}>;

export const RULE_FAMILY_ICONS: Record<RuleFamily, RuleFamilyIconComponent> = {
  enforce: ShieldCheck,
  guide: ScanSearch,
  learn: Brain,
};

/** Accessible name for the family tile; sighted users read the glyph alone. */
export const RULE_FAMILY_LABELS: Record<RuleFamily, string> = {
  enforce: 'Enforce rule',
  guide: 'Guide rule',
  learn: 'Learn rule',
};

export type RuleCategoryId = 'data' | 'tooling' | 'security' | 'quality' | 'memory' | 'budget';

export interface RuleCategory {
  id: RuleCategoryId;
  label: string;
  description: string;
  icon: Component;
}

export const RULE_CATEGORY_ORDER: readonly RuleCategoryId[] = [
  'data',
  'tooling',
  'security',
  'quality',
  'memory',
  'budget',
];

export const RULE_CATEGORIES: Record<RuleCategoryId, RuleCategory> = {
  data: {
    id: 'data',
    label: 'Data protection',
    description: 'Keep sensitive data and structured output inside trusted boundaries',
    icon: Lock,
  },
  tooling: {
    id: 'tooling',
    label: 'Tool governance',
    description: 'Authorize, bound, and stabilize agent tool use',
    icon: Wrench,
  },
  security: {
    id: 'security',
    label: 'Prompt & security',
    description: 'Block injection, leakage, unsafe content, and policy violations',
    icon: MessageSquareWarning,
  },
  quality: {
    id: 'quality',
    label: 'Quality & grounding',
    description: 'Verify answers and task fulfillment against evidence',
    icon: ClipboardCheck,
  },
  memory: {
    id: 'memory',
    label: 'Memory & context',
    description: 'Extract durable facts from settled conversations and inject them as context',
    icon: Brain,
  },
  budget: {
    id: 'budget',
    label: 'Context budget',
    description: 'Keep requests, history, and responses within limits',
    icon: Gauge,
  },
};

const GUIDE_CATEGORY: Record<GuideKey, RuleCategoryId> = {
  'file-naming': 'tooling',
  'required-files': 'quality',
  'docs-terminology': 'quality',
  'docs-structure': 'quality',
  'ui-visual': 'quality',
  custom: 'quality',
};

export interface UnifiedRuleEntry {
  /** Stable across reloads: `enforce:<wire-id>` / `guide:<wire-id>` / `learn:<wire-id>`. */
  uid: string;
  family: RuleFamily;
  /** Semantic key: GuardrailRuleId, GuideKey, or MemoryRuleKey. */
  key: string;
  /** Wire identifier used by PATCH /rules/:id. */
  id: string;
  label: string;
  summary: string;
  category: RuleCategoryId;
  /** Present in the active list (added) versus only in the Add Rule catalog. */
  added: boolean;
  enabled: boolean;
}

function paramMatchesDefault(field: ParamField, raw: unknown): boolean {
  if (field.kind === 'toolCallDenylistRules') {
    if (typeof raw === 'string') {
      try {
        const parsed = JSON.parse(raw) as unknown;
        return Array.isArray(parsed) && parsed.length === 0;
      } catch {
        return false;
      }
    }
    return Array.isArray(raw) && raw.length === 0;
  }
  if (field.kind === 'choiceList' || field.kind === 'stringList') {
    const values = Array.isArray(raw)
      ? raw.filter((entry): entry is string => typeof entry === 'string')
      : String(raw)
          .split(',')
          .map((entry) => entry.trim())
          .filter(Boolean);
    const defaults = String(field.default)
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean);
    return arraysEqual(values, defaults);
  }
  if (field.kind === 'boolean') return raw === Boolean(field.default);
  if (field.kind === 'number') return Number(raw) === Number(field.default);
  return String(raw) === String(field.default);
}

function arraysEqual(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((entry, index) => entry === right[index]);
}

/**
 * An enforce-family rule counts as configured when it is enabled or carries a
 * non-default configuration. A disabled rule reset to its shipped defaults is
 * considered "not added" and lives only in the Add Rule catalog.
 */
export function enforceConfigIsCustomized(
  rule: GuardrailRuleDef,
  config: Record<string, unknown> | undefined,
): boolean {
  if (!config) return false;
  if (typeof config.action === 'string' && config.action !== rule.defaultAction) return true;
  return rule.params.some(
    (field) => config[field.key] !== undefined && !paramMatchesDefault(field, config[field.key]),
  );
}

export function isEnforceAdded(rule: GuardrailRuleDef, record: GuardrailRule | undefined): boolean {
  if (!record) return false;
  return record.enabled !== false || enforceConfigIsCustomized(rule, record.config);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Deep equality for plain JSON configuration objects. */
export function jsonDeepEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (typeof left !== typeof right) return false;
  if (Array.isArray(left) && Array.isArray(right)) {
    return (
      left.length === right.length && left.every((item, index) => jsonDeepEqual(item, right[index]))
    );
  }
  if (isPlainObject(left) && isPlainObject(right)) {
    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);
    if (leftKeys.length !== rightKeys.length) return false;
    return leftKeys.every(
      (key) => Object.hasOwn(right, key) && jsonDeepEqual(left[key], right[key]),
    );
  }
  return false;
}

/** A guide is added when it is custom, active, or carrying non-default configuration. */
export function isGuideAdded(guide: Guide): boolean {
  if (guide.key === 'custom') return true;
  if (guide.status === 'enabled') return true;
  return !jsonDeepEqual(guide.configuration, defaultGuideConfiguration(guide.key));
}

export function buildEnforceEntries(rules: readonly GuardrailRule[]): UnifiedRuleEntry[] {
  const byId = new Map(rules.map((rule) => [rule.id, rule]));
  return guardrailRules.map((def) => {
    const wireId = guardrailPluginIds[def.rule as GuardrailRuleId];
    const record = byId.get(wireId);
    return {
      uid: `enforce:${wireId}`,
      family: 'enforce',
      key: def.rule,
      id: wireId,
      label: def.label,
      summary: def.summary,
      category: def.group,
      added: isEnforceAdded(def, record),
      enabled: record?.enabled === true,
    };
  });
}

export function buildGuideEntries(guides: readonly Guide[]): UnifiedRuleEntry[] {
  return guides.map((guide) => ({
    uid: `guide:${guide.id}`,
    family: 'guide',
    key: guide.key,
    id: guide.id,
    label: guide.name,
    summary: guide.description,
    category: GUIDE_CATEGORY[guide.key],
    added: isGuideAdded(guide),
    enabled: guide.status === 'enabled',
  }));
}

/** The single learn policy is always present; its enabled flag controls runs. */
export function buildLearnEntries(rules: readonly MemoryRule[]): UnifiedRuleEntry[] {
  return rules.map((rule) => ({
    uid: `learn:${rule.id}`,
    family: 'learn',
    key: rule.key,
    id: rule.id,
    label: rule.name,
    summary: rule.description,
    category: 'memory',
    added: true,
    enabled: rule.status === 'enabled',
  }));
}

export function buildRoster(
  enforce: readonly GuardrailRule[],
  guide: readonly Guide[],
  learn: readonly MemoryRule[],
): UnifiedRuleEntry[] {
  return [
    ...buildEnforceEntries(enforce),
    ...buildGuideEntries(guide),
    ...buildLearnEntries(learn),
  ];
}

export type FamilyFilter = 'all' | RuleFamily;

/** The `?family=` query value is the family id itself. */
export type RuleFamilyQueryValue = RuleFamily;

/** Parse the `family` query value; unknown or absent values mean All. */
export function familyFromQueryValue(value: string | null): FamilyFilter {
  return value === 'enforce' || value === 'guide' || value === 'learn' ? value : 'all';
}

/** Serialize the active filter for the URL; All removes the parameter. */
export function familyToQueryValue(family: FamilyFilter): RuleFamilyQueryValue | null {
  return family === 'all' ? null : family;
}

export function entryMatchesQuery(entry: UnifiedRuleEntry, query: string): boolean {
  const term = query.trim().toLowerCase();
  if (!term) return true;
  return (
    entry.label.toLowerCase().includes(term) ||
    entry.summary.toLowerCase().includes(term) ||
    RULE_CATEGORIES[entry.category].label.toLowerCase().includes(term)
  );
}

/** Rules shown in the active list: added, family filter, and search. */
export function selectVisibleEntries(
  entries: readonly UnifiedRuleEntry[],
  filter: FamilyFilter,
  query: string,
): UnifiedRuleEntry[] {
  return entries.filter(
    (entry) =>
      entry.added &&
      (filter === 'all' || entry.family === filter) &&
      entryMatchesQuery(entry, query),
  );
}

/** Catalog rows: every rule matching family/search, with its added flag. */
export function selectCatalogEntries(
  entries: readonly UnifiedRuleEntry[],
  filter: FamilyFilter,
  query: string,
): UnifiedRuleEntry[] {
  return entries.filter(
    (entry) => (filter === 'all' || entry.family === filter) && entryMatchesQuery(entry, query),
  );
}

export interface RuleCategoryGroup {
  category: RuleCategory;
  entries: UnifiedRuleEntry[];
}

export function groupEntriesByCategory(entries: readonly UnifiedRuleEntry[]): RuleCategoryGroup[] {
  return RULE_CATEGORY_ORDER.map((categoryId) => ({
    category: RULE_CATEGORIES[categoryId],
    entries: entries.filter((entry) => entry.category === categoryId),
  })).filter((group) => group.entries.length > 0);
}

export function countAddedByFamily(
  entries: readonly UnifiedRuleEntry[],
): Record<RuleFamily, number> {
  return {
    enforce: entries.filter((entry) => entry.family === 'enforce' && entry.added).length,
    guide: entries.filter((entry) => entry.family === 'guide' && entry.added).length,
    learn: entries.filter((entry) => entry.family === 'learn' && entry.added).length,
  };
}
