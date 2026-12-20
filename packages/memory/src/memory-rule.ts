import { hashBuiltinMemoryRuleId } from './memory-ids.js';

/**
 * Product-facing memory policy.
 *
 * Memory has exactly one extraction policy per project. The user expresses what
 * is worth remembering as a list of free-text focus points; a cheap screening
 * model decides whether a settled conversation is relevant before the more
 * expensive extractor runs. The five memory kinds are output vocabulary only:
 * the extractor classifies each statement and the user can reclassify it later.
 *
 * The neutral `@provon/rules` statement still carries trigger/match/evaluator;
 * this configuration is the memory-owned vocabulary projected into evaluator
 * params.
 */

export const MEMORY_RULE_KEY = 'memory';
export type MemoryRuleKey = typeof MEMORY_RULE_KEY;

export type MemoryRuleStatus = 'enabled' | 'disabled';

/** Publishing floor for extractor candidates; not exposed as a user control. */
export const RECOMMENDED_MEMORY_CONFIDENCE = 0.6;
/** Hard cap on memories one extraction run may publish. */
export const DEFAULT_MAX_MEMORIES_PER_RUN = 20;
export const MAX_MEMORIES_PER_RUN_CAP = 100;

/** Focus-point list bounds: users may configure many, each a short phrase. */
export const MAX_FOCUS_POINTS = 200;
export const MAX_FOCUS_POINT_LENGTH = 200;

/** Screening uses a smaller evidence window because it only judges relevance. */
export const SCREENING_EVIDENCE_MAX_CHARS = 12_000;
export const SCREENING_MAX_TOKENS = 256;

export interface MemoryRuleConfiguration {
  /** What this project wants remembered; the primary user-configured surface. */
  focusPoints: string[];
  /**
   * Cheap relevance model ref. Configure a low-cost model to keep screening
   * inexpensive; null falls back to the project default decision model.
   */
  screeningModel: string | null;
  /** Extraction model ref; null uses the project default decision model. */
  extractionModel: string | null;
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
  defaultFocusPoints: readonly string[];
  defaultConfiguration: MemoryRuleConfiguration;
}

/**
 * Recommended starting focus points, merged from the former five built-in
 * families. They are prefilled but fully editable and removable.
 */
export const DEFAULT_MEMORY_FOCUS_POINTS: readonly string[] = [
  'coding conventions and style rules',
  'build, test, typecheck and lint commands',
  'directory layout and naming rules',
  'review, commit and pull-request workflow',
  'durable user preferences: language, tone and delivery format',
  'tooling choices and preferred libraries',
  'framework and architecture choices with rationale',
  'architecture boundaries and accepted trade-offs',
  'required runtimes, versions and package managers',
  'local services, ports and endpoints',
  'environment setup and configuration steps',
  'repeatable release and deploy procedures',
  'troubleshooting runbooks and successful fixes',
];

export const MEMORY_RULE_DEFINITION: BuiltinMemoryRuleDefinition = {
  key: MEMORY_RULE_KEY,
  name: 'Memory extraction',
  description:
    'Extract durable, actionable facts from settled conversations that match the focus points below. A screening model filters irrelevant conversations first to reduce cost.',
  defaultFocusPoints: DEFAULT_MEMORY_FOCUS_POINTS,
  defaultConfiguration: {
    focusPoints: [...DEFAULT_MEMORY_FOCUS_POINTS],
    screeningModel: null,
    extractionModel: null,
  },
};

export function defaultMemoryRuleConfiguration(): MemoryRuleConfiguration {
  return structuredClone(MEMORY_RULE_DEFINITION.defaultConfiguration);
}

export function normalizeMemoryRuleConfiguration(
  input: Partial<MemoryRuleConfiguration> | undefined,
): MemoryRuleConfiguration {
  const raw = input ?? {};
  return {
    focusPoints: normalizeFocusPoints(raw.focusPoints),
    screeningModel: normalizeModelRef(raw.screeningModel),
    extractionModel: normalizeModelRef(raw.extractionModel),
  };
}

/**
 * Merge a persisted/partial configuration over defaults. Missing focus points
 * fall back to the recommended set so an empty/partial row never disables the
 * policy silently.
 */
export function resolveMemoryRuleConfiguration(
  input: Partial<MemoryRuleConfiguration> | undefined,
): MemoryRuleConfiguration {
  const normalized = normalizeMemoryRuleConfiguration(input);
  if (normalized.focusPoints.length === 0) {
    normalized.focusPoints = [...DEFAULT_MEMORY_FOCUS_POINTS];
  }
  return normalized;
}

function normalizeFocusPoints(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string') continue;
    const normalized = entry.normalize('NFKC').replace(/\s+/g, ' ').trim();
    if (!normalized) continue;
    const identity = normalized.toLowerCase();
    if (seen.has(identity)) continue;
    seen.add(identity);
    result.push(normalized.slice(0, MAX_FOCUS_POINT_LENGTH));
    if (result.length >= MAX_FOCUS_POINTS) break;
  }
  return result;
}

function normalizeModelRef(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, 200) : null;
}

export function hashMemoryRuleId(projectId: string, key: string = MEMORY_RULE_KEY): string {
  return hashBuiltinMemoryRuleId(projectId, key);
}
