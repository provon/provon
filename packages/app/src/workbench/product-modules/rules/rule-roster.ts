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
import {
  defaultDiagnosticRuleConfiguration,
  type DiagnosticRule,
  type DiagnosticRuleKey,
} from '@provon/diagnostics/rules/definitions';
import {
  defaultMemoryRuleConfiguration,
  type MemoryRule,
  type MemoryRuleKey,
} from '@provon/memory';

/**
 * One roster across all rule families. The Rules page renders every rule as a
 * row in this single list; family-specific editors stay behind each row.
 */
export type RuleFamily = 'guardrails' | 'diagnosis' | 'memory';

/**
 * The one visual code for a rule family, rendered on every card's main tile
 * and on the filter tabs. Individual rules do not carry their own glyph on
 * the Rules surface; the tile tint still encodes the rule's current action.
 * The product-wide vocabulary is shield for guardrails, scan for
 * diagnostics, and brain for memory extraction.
 */
export type RuleFamilyIconComponent = Component<{
  class?: string;
  'aria-hidden'?: boolean | 'true' | 'false';
}>;

export const RULE_FAMILY_ICONS: Record<RuleFamily, RuleFamilyIconComponent> = {
  guardrails: ShieldCheck,
  diagnosis: ScanSearch,
  memory: Brain,
};

/** Accessible name for the family tile; sighted users read the glyph alone. */
export const RULE_FAMILY_LABELS: Record<RuleFamily, string> = {
  guardrails: 'Guardrail rule',
  diagnosis: 'Diagnostic rule',
  memory: 'Memory rule',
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

const DIAGNOSTIC_CATEGORY: Record<DiagnosticRuleKey, RuleCategoryId> = {
  safety: 'security',
  'tool-correctness': 'tooling',
  'runtime-reliability': 'tooling',
  'task-fulfillment': 'quality',
  'answer-grounding': 'quality',
};

/** Every built-in memory rule belongs to the memory & context category. */
const MEMORY_CATEGORY: Record<MemoryRuleKey, RuleCategoryId> = {
  'project-conventions': 'memory',
  'user-preferences': 'memory',
  'architecture-decisions': 'memory',
  'environment-facts': 'memory',
  workflows: 'memory',
};

export interface UnifiedRuleEntry {
  /** Stable across reloads: `guardrails:<wire-id>` / `diagnosis:<wire-id>` / `memory:<wire-id>`. */
  uid: string;
  family: RuleFamily;
  /** Semantic key: GuardrailRuleId, DiagnosticRuleKey, or MemoryRuleKey. */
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
 * A guardrail plugin counts as configured when it is enabled or carries a
 * non-default configuration. A disabled rule reset to its shipped defaults is
 * considered "not added" and lives only in the Add Rule catalog.
 */
export function guardrailConfigIsCustomized(
  rule: GuardrailRuleDef,
  config: Record<string, unknown> | undefined,
): boolean {
  if (!config) return false;
  if (typeof config.action === 'string' && config.action !== rule.defaultAction) return true;
  return rule.params.some(
    (field) => config[field.key] !== undefined && !paramMatchesDefault(field, config[field.key]),
  );
}

export function isGuardrailAdded(
  rule: GuardrailRuleDef,
  record: GuardrailRule | undefined,
): boolean {
  if (!record) return false;
  return record.enabled !== false || guardrailConfigIsCustomized(rule, record.config);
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

/** A diagnosis family is added when active or carrying non-default configuration. */
export function isDiagnosisAdded(rule: DiagnosticRule): boolean {
  if (rule.status === 'enabled') return true;
  return !jsonDeepEqual(rule.configuration, defaultDiagnosticRuleConfiguration());
}

export function buildGuardrailEntries(rules: readonly GuardrailRule[]): UnifiedRuleEntry[] {
  const byId = new Map(rules.map((rule) => [rule.id, rule]));
  return guardrailRules.map((def) => {
    const wireId = guardrailPluginIds[def.rule as GuardrailRuleId];
    const record = byId.get(wireId);
    return {
      uid: `guardrails:${wireId}`,
      family: 'guardrails',
      key: def.rule,
      id: wireId,
      label: def.label,
      summary: def.summary,
      category: def.group,
      added: isGuardrailAdded(def, record),
      enabled: record?.enabled === true,
    };
  });
}

export function buildDiagnosisEntries(rules: readonly DiagnosticRule[]): UnifiedRuleEntry[] {
  return rules.map((rule) => ({
    uid: `diagnosis:${rule.id}`,
    family: 'diagnosis',
    key: rule.key,
    id: rule.id,
    label: rule.name,
    summary: rule.description,
    category: DIAGNOSTIC_CATEGORY[rule.key],
    added: isDiagnosisAdded(rule),
    enabled: rule.status === 'enabled',
  }));
}

/** A memory family is added when active or carrying non-default configuration. */
export function isMemoryAdded(rule: MemoryRule): boolean {
  if (rule.status === 'enabled') return true;
  return !jsonDeepEqual(rule.configuration, defaultMemoryRuleConfiguration(rule.key));
}

export function buildMemoryEntries(rules: readonly MemoryRule[]): UnifiedRuleEntry[] {
  return rules.map((rule) => ({
    uid: `memory:${rule.id}`,
    family: 'memory',
    key: rule.key,
    id: rule.id,
    label: rule.name,
    summary: rule.description,
    category: MEMORY_CATEGORY[rule.key],
    added: isMemoryAdded(rule),
    enabled: rule.status === 'enabled',
  }));
}

export function buildRoster(
  guardrails: readonly GuardrailRule[],
  diagnosis: readonly DiagnosticRule[],
  memory: readonly MemoryRule[],
): UnifiedRuleEntry[] {
  return [
    ...buildGuardrailEntries(guardrails),
    ...buildDiagnosisEntries(diagnosis),
    ...buildMemoryEntries(memory),
  ];
}

export type FamilyFilter = 'all' | RuleFamily;

/**
 * User-facing `?family=` query values. The internal family ids follow the
 * domain packages (`guardrails`/`diagnosis`/`memory`); the URL speaks the
 * product vocabulary shown on the tabs (`guardrails`/`diagnostics`/`memories`).
 * The query key stays `family` because the same key names the settings model
 * families. The guardrails value is identical on both layers.
 */
export const RULE_FAMILY_QUERY_VALUE: Record<RuleFamily, string> = {
  guardrails: 'guardrails',
  diagnosis: 'diagnostics',
  memory: 'memories',
};

/** Parse the `family` query value; unknown or absent values mean All. */
export function familyFromQueryValue(value: string | null): FamilyFilter {
  if (value === RULE_FAMILY_QUERY_VALUE.guardrails) return 'guardrails';
  if (value === RULE_FAMILY_QUERY_VALUE.diagnosis) return 'diagnosis';
  if (value === RULE_FAMILY_QUERY_VALUE.memory) return 'memory';
  return 'all';
}

/** Serialize the active filter for the URL; All removes the parameter. */
export function familyToQueryValue(family: FamilyFilter): string | null {
  return family === 'all' ? null : RULE_FAMILY_QUERY_VALUE[family];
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
    guardrails: entries.filter((entry) => entry.family === 'guardrails' && entry.added).length,
    diagnosis: entries.filter((entry) => entry.family === 'diagnosis' && entry.added).length,
    memory: entries.filter((entry) => entry.family === 'memory' && entry.added).length,
  };
}
