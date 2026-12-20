import type { Rule } from '@provon/rules';
import {
  MEMORY_RULE_KEY,
  RECOMMENDED_MEMORY_CONFIDENCE,
  normalizeMemoryRuleConfiguration,
  type MemoryRule,
  type MemoryRuleConfiguration,
  type MemoryRuleKey,
  type MemoryRuleStatus,
} from './memory-rule.js';

/**
 * Lossless projection between the neutral `@provon/rules` statement and the
 * memory-native policy. The generic slots carry trigger/adjudication; the
 * focus list and model refs live on the extractor evaluator params.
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
  const screeningModel = configuration.screeningModel?.trim() || undefined;
  return {
    id: input.id,
    key: input.key,
    enabled: input.status === 'enabled',
    trigger: 'conversation_settled',
    evaluators: [
      {
        kind: EXTRACTOR_KIND,
        task: 'extract',
        ...(modelRef ? { modelRef } : {}),
        outputSchemaRef: MEMORY_OUTPUT_SCHEMA_REF,
        params: {
          focusPoints: [...configuration.focusPoints],
          ...(screeningModel ? { screeningModel } : {}),
        },
      },
    ],
    adjudication: {
      minConfidence: RECOMMENDED_MEMORY_CONFIDENCE,
      // Memory extraction is enrichment: an evaluator failure skips the run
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

  return normalizeMemoryRuleConfiguration({
    focusPoints: Array.isArray(params['focusPoints'])
      ? (params['focusPoints'] as string[])
      : undefined,
    screeningModel: typeof params['screeningModel'] === 'string' ? params['screeningModel'] : null,
    extractionModel: modelRef,
  });
}

export function canonicalToMemoryStatus(rule: Rule): MemoryRuleStatus {
  return rule.enabled ? 'enabled' : 'disabled';
}

/** Joins a canonical rule with the memory policy metadata. */
export function canonicalToMemoryRule(rule: Rule): MemoryRule {
  const key = MEMORY_RULE_KEY;
  return {
    id: rule.id,
    key,
    name: 'Memory extraction',
    description:
      'Extract durable, actionable facts from settled conversations that match the configured focus points.',
    status: canonicalToMemoryStatus(rule),
    configuration: canonicalToMemoryConfiguration(rule),
  };
}
