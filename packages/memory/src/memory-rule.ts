import { MEMORY_KINDS, isMemoryKind, type MemoryKind } from './memory-kinds.js';
import { hashBuiltinMemoryRuleId } from './memory-ids.js';

/**
 * Product-facing memory rule configuration. A rule answers "what should this
 * project remember from settled conversations and under which policy". The
 * neutral `@provon/rules` statement carries trigger/match/evaluator/action; this
 * configuration is the memory-owned vocabulary projected into evaluator params.
 */

export const MEMORY_RULE_KEYS = [
  'project-conventions',
  'user-preferences',
  'architecture-decisions',
  'environment-facts',
  'workflows',
] as const;

export type MemoryRuleKey = (typeof MEMORY_RULE_KEYS)[number];
export type MemoryRuleStatus = 'enabled' | 'disabled';

export interface MemoryRuleConfiguration {
  /** When non-empty, only conversations containing one of these keywords run. */
  keywords: string[];
  /** Memory kinds this rule is allowed to write. */
  kinds: MemoryKind[];
  /** Free-text focus areas handed to the extractor (what to look for). */
  focus: string[];
  /** Override the deployment extraction model; null uses the default. */
  extractionModel: string | null;
  /** Minimum candidate confidence before a memory is published. */
  minConfidence: number;
  /** Lifetime in days; null keeps the memory until explicitly forgotten. */
  ttlDays: number | null;
  /** Upper bound on memories a single run may publish. */
  maxMemoriesPerRun: number;
}

export interface MemoryRule {
  id: string;
  key: MemoryRuleKey;
  name: string;
  description: string;
  status: MemoryRuleStatus;
  configuration: MemoryRuleConfiguration;
}

export interface BuiltinMemoryRuleDefinition {
  key: MemoryRuleKey;
  name: string;
  description: string;
  kinds: readonly MemoryKind[];
  defaultFocus: readonly string[];
  defaultConfiguration: MemoryRuleConfiguration;
}

export const RECOMMENDED_MEMORY_CONFIDENCE = 0.6;
export const DEFAULT_MEMORY_TTL_DAYS: number | null = null;
export const DEFAULT_MAX_MEMORIES_PER_RUN = 20;
export const MAX_MEMORIES_PER_RUN_CAP = 100;
export const MAX_TTL_DAYS = 3650;

function defaultConfiguration(
  kinds: readonly MemoryKind[],
  focus: readonly string[],
): MemoryRuleConfiguration {
  return {
    keywords: [],
    kinds: [...kinds],
    focus: [...focus],
    extractionModel: null,
    minConfidence: RECOMMENDED_MEMORY_CONFIDENCE,
    ttlDays: DEFAULT_MEMORY_TTL_DAYS,
    maxMemoriesPerRun: DEFAULT_MAX_MEMORIES_PER_RUN,
  };
}

export const BUILTIN_MEMORY_RULES: readonly BuiltinMemoryRuleDefinition[] = [
  builtinRule(
    'project-conventions',
    'Project conventions',
    'Remember recurring coding conventions, commands, directory layout, and workflow rules the project enforces.',
    ['project_convention', 'workflow'],
    [
      'coding conventions',
      'build and test commands',
      'directory and naming rules',
      'review and commit workflow',
    ],
  ),
  builtinRule(
    'user-preferences',
    'User preferences',
    'Remember durable user preferences and working style expressed across conversations.',
    ['user_preference'],
    ['language and tone preferences', 'tooling choices', 'how the user wants work delivered'],
  ),
  builtinRule(
    'architecture-decisions',
    'Architecture decisions',
    'Remember stable technical decisions, their rationale, and explicitly chosen trade-offs.',
    ['architecture_decision'],
    [
      'framework and library choices',
      'architecture boundaries',
      'accepted trade-offs and rationale',
    ],
  ),
  builtinRule(
    'environment-facts',
    'Environment facts',
    'Remember stable local and deployment environment facts, endpoints, and required tooling.',
    ['environment_fact'],
    ['required runtimes and versions', 'local services and ports', 'environment setup steps'],
  ),
  builtinRule(
    'workflows',
    'Reusable workflows',
    'Remember repeatable multi-step procedures that succeeded and can be reused.',
    ['workflow'],
    ['recurring operational procedures', 'release and deploy steps', 'troubleshooting runbooks'],
  ),
];

const RULE_DEFINITIONS = new Map(BUILTIN_MEMORY_RULES.map((rule) => [rule.key, rule]));

function builtinRule(
  key: MemoryRuleKey,
  name: string,
  description: string,
  kinds: readonly MemoryKind[],
  focus: readonly string[],
): BuiltinMemoryRuleDefinition {
  return {
    key,
    name,
    description,
    kinds,
    defaultFocus: focus,
    defaultConfiguration: defaultConfiguration(kinds, focus),
  };
}

export function memoryRuleDefinition(key: MemoryRuleKey): BuiltinMemoryRuleDefinition {
  const definition = RULE_DEFINITIONS.get(key);
  if (!definition) throw new Error(`Unknown memory rule definition: ${key}`);
  return definition;
}

export function isMemoryRuleKey(value: string): value is MemoryRuleKey {
  return (MEMORY_RULE_KEYS as readonly string[]).includes(value as MemoryRuleKey);
}

export function defaultMemoryRuleConfiguration(key: MemoryRuleKey): MemoryRuleConfiguration {
  return structuredClone(memoryRuleDefinition(key).defaultConfiguration);
}

export function normalizeMemoryRuleConfiguration(
  input: Partial<MemoryRuleConfiguration> | undefined,
  fallbackKinds?: readonly MemoryKind[],
): MemoryRuleConfiguration {
  const raw = input ?? {};
  const keywords = normalizeStringList(raw.keywords, 64);
  const focus = normalizeStringList(raw.focus, 32);
  const kinds = normalizeKinds(raw.kinds, fallbackKinds);
  const minConfidence = clampNumber(raw.minConfidence, 0, 1, RECOMMENDED_MEMORY_CONFIDENCE);
  const maxMemoriesPerRun = clampInt(
    raw.maxMemoriesPerRun,
    1,
    MAX_MEMORIES_PER_RUN_CAP,
    DEFAULT_MAX_MEMORIES_PER_RUN,
  );
  const ttlDays = normalizeTtl(raw.ttlDays);
  const extractionModel =
    typeof raw.extractionModel === 'string' && raw.extractionModel.trim()
      ? raw.extractionModel.trim()
      : null;
  return {
    keywords,
    kinds,
    focus,
    extractionModel,
    minConfidence,
    ttlDays,
    maxMemoriesPerRun,
  };
}

function normalizeKinds(value: unknown, fallback: readonly MemoryKind[] | undefined): MemoryKind[] {
  if (!Array.isArray(value)) return [...(fallback ?? MEMORY_KINDS)];
  const seen = new Set<MemoryKind>();
  const result: MemoryKind[] = [];
  for (const entry of value) {
    if (isMemoryKind(entry) && !seen.has(entry)) {
      seen.add(entry);
      result.push(entry);
    }
  }
  return result.length > 0 ? result : [...(fallback ?? MEMORY_KINDS)];
}

function normalizeStringList(value: unknown, max: number): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string') continue;
    const normalized = entry.normalize('NFKC').trim();
    const identity = normalized.toLowerCase();
    if (!normalized || seen.has(identity)) continue;
    seen.add(identity);
    result.push(normalized.slice(0, 200));
    if (result.length >= max) break;
  }
  return result;
}

function normalizeTtl(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const days = Math.floor(value);
  if (days <= 0) return null;
  return Math.min(days, MAX_TTL_DAYS);
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(value)));
}

export function hashMemoryRuleId(projectId: string, key: MemoryRuleKey): string {
  return hashBuiltinMemoryRuleId(projectId, key);
}
