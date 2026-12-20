import { describe, expect, it } from 'vitest';
import { validateRule } from '@provon/rules';
import {
  canonicalToMemoryRule,
  memoryRuleToCanonical,
  MEMORY_BINDING_ID,
  MEMORY_OWNER,
  MEMORY_TARGET,
} from './projection.js';
import { defaultMemoryRuleConfiguration, MEMORY_RULE_KEY } from './memory-rule.js';
import type { RuleCapability } from '@provon/rules';

const memoryCapability: RuleCapability = {
  bindingId: MEMORY_BINDING_ID,
  owner: MEMORY_OWNER,
  synchronous: false,
  triggers: ['conversation_settled', 'backfill'],
  actions: [
    { verb: 'write', targets: [MEMORY_TARGET] },
    { verb: 'record', targets: ['telemetry'] },
  ],
};

describe('memory projection', () => {
  it('round-trips the single policy through the neutral contract', () => {
    const configuration = defaultMemoryRuleConfiguration();
    configuration.screeningModel = 'cheap-model';
    configuration.extractionModel = 'strong-model';
    const canonical = memoryRuleToCanonical({
      id: 'mmrl123',
      key: MEMORY_RULE_KEY,
      status: 'enabled',
      configuration,
    });

    expect(canonical.trigger).toBe('conversation_settled');
    expect(canonical.actions).toContainEqual({ verb: 'write', target: 'memory' });
    expect(canonical.evaluators[0]).toMatchObject({
      kind: 'llm',
      task: 'extract',
      outputSchemaRef: 'memory-entry-v1',
      modelRef: 'strong-model',
    });
    expect(
      (canonical.evaluators[0] as { params: Record<string, unknown> }).params.focusPoints,
    ).toEqual(configuration.focusPoints);
    expect(
      (canonical.evaluators[0] as { params: Record<string, unknown> }).params.screeningModel,
    ).toBe('cheap-model');

    const validation = validateRule(canonical, [memoryCapability]);
    expect(validation.valid, validation.errors.join('; ')).toBe(true);

    const restored = canonicalToMemoryRule(canonical);
    expect(restored.key).toBe(MEMORY_RULE_KEY);
    expect(restored.status).toBe('enabled');
    expect(restored.configuration.focusPoints).toEqual(configuration.focusPoints);
    expect(restored.configuration.screeningModel).toBe('cheap-model');
    expect(restored.configuration.extractionModel).toBe('strong-model');
  });

  it('projects disabled status without a keyword match block', () => {
    const canonical = memoryRuleToCanonical({
      id: 'mmrl_x',
      key: MEMORY_RULE_KEY,
      status: 'disabled',
      configuration: defaultMemoryRuleConfiguration(),
    });
    expect(canonical.enabled).toBe(false);
    expect(canonical.match).toBeUndefined();
    expect(canonicalToMemoryRule(canonical).status).toBe('disabled');
  });
});
