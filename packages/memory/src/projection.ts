import type { Rule } from '@provon/rules';
import {
  memoryRuleDefinition,
  normalizeMemoryRuleConfiguration,
  type MemoryRule,
  type MemoryRuleConfiguration,
  type MemoryRuleKey,
  type MemoryRuleStatus,
} from './memory-rule.js';

/**
 * Lossless projection between the neutral `@provon/rules` statement and the
 * memory-native configuration. Mirrors the diagnostics projection: generic
 * slots carry trigger/match/adjudication, memory vocabulary lives on the
 * extractor evaluator params.
 */

export const MEMORY_OWNER = 'memory';
export const MEMORY_BINDING_ID = 'memory-extraction';
export const MEMORY_TARGET = 'memory';
export const MEMORY_OUTPUT_SCHEMA_REF = 'memory-entry-v1';
const TELEMETRY_TARGET = 'telemetry';
const EXTRACTOR_KIND = 'llm';

export interface MemoryRuleProjection {
  id: string;
  key: MemoryRuleKey;
  status: MemoryRuleStatus;
  configuration: MemoryRuleConfiguration;
}

export function memoryRuleToCanonical(input: MemoryRuleProjection): Rule {
  const configuration = input.configuration;
  const modelRef = configuration.extractionModel?.trim() || undefined;
  return {
    id: input.id,
    key: input.key,
    enabled: input.status === 'enabled',
    trigger: 'conversation_settled',
    ...(configuration.keywords.length > 0
      ? { match: { keywords: [...configuration.keywords] } }
      : {}),
    evaluators: [
      {
        kind: EXTRACTOR_KIND,
        task: 'extract',
        ...(modelRef ? { modelRef } : {}),
        outputSchemaRef: MEMORY_OUTPUT_SCHEMA_REF,
        params: {
          kinds: [...configuration.kinds],
          focus: [...configuration.focus],
          ...(configuration.ttlDays !== null ? { ttlDays: configuration.ttlDays } : {}),
          maxMemoriesPerRun: configuration.maxMemoriesPerRun,
        },
      },
    ],
    adjudication: {
      minConfidence: configuration.minConfidence,
      // Memory extraction is enrichment: an evaluator failure skips this rule
      // rather than blocking an agent action. The run failure is still recorded.
      failPolicy: 'skip',
      review: 'none',
    },
    actions: [
      { verb: 'write', target: MEMORY_TARGET },
      { verb: 'record', target: TELEMETRY_TARGET },
    ],
  };
}

/** Reconstructs the native configuration from a canonical memory rule. */
export function canonicalToMemoryConfiguration(rule: Rule): MemoryRuleConfiguration {
  const extractor = rule.evaluators.find((evaluator) => evaluator.kind === 'llm');
  const params = extractor && 'params' in extractor ? (extractor.params ?? {}) : {};
  const modelRef =
    extractor && 'modelRef' in extractor && typeof extractor.modelRef === 'string'
      ? extractor.modelRef
      : null;

  return normalizeMemoryRuleConfiguration(
    {
      keywords: [...(rule.match?.keywords ?? [])],
      kinds: Array.isArray(params['kinds'])
        ? (params['kinds'] as MemoryRuleConfiguration['kinds'])
        : undefined,
      focus: Array.isArray(params['focus']) ? (params['focus'] as string[]) : undefined,
      extractionModel: modelRef,
      minConfidence:
        typeof rule.adjudication.minConfidence === 'number'
          ? rule.adjudication.minConfidence
          : undefined,
      ttlDays: typeof params['ttlDays'] === 'number' ? params['ttlDays'] : null,
      maxMemoriesPerRun:
        typeof params['maxMemoriesPerRun'] === 'number' ? params['maxMemoriesPerRun'] : undefined,
    },
    // A projection rebuilt from an unknown/partial row falls back to the key's
    // built-in kinds rather than the whole catalog.
    undefined,
  );
}

export function canonicalToMemoryStatus(rule: Rule): MemoryRuleStatus {
  return rule.enabled ? 'enabled' : 'disabled';
}

/** Joins a canonical rule with its built-in definition metadata. */
export function canonicalToMemoryRule(rule: Rule): MemoryRule {
  const key = rule.key;
  if (!key) throw new Error('Canonical memory rule is missing its stable key');
  const definition = memoryRuleDefinition(key as MemoryRuleKey);
  return {
    id: rule.id,
    key: definition.key,
    name: definition.name,
    description: definition.description,
    status: canonicalToMemoryStatus(rule),
    configuration: canonicalToMemoryConfiguration(rule),
  };
}
