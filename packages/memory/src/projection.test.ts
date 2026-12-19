import { describe, expect, it } from 'vitest';
import { validateRule } from '@provon/rules';
import {
  canonicalToMemoryRule,
  memoryRuleToCanonical,
  MEMORY_BINDING_ID,
  MEMORY_OWNER,
  MEMORY_TARGET,
} from './projection.js';
import {
  defaultMemoryRuleConfiguration,
  memoryRuleDefinition,
  hashMemoryRuleId,
} from './memory-rule.js';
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
  it('round-trips a built-in rule through the neutral contract', () => {
    const definition = memoryRuleDefinition('project-conventions');
    const id = hashMemoryRuleId('project_1', definition.key);
    const canonical = memoryRuleToCanonical({
      id,
      key: definition.key,
      status: 'enabled',
      configuration: defaultMemoryRuleConfiguration(definition.key),
    });

    expect(canonical.trigger).toBe('conversation_settled');
    expect(canonical.actions).toContainEqual({ verb: 'write', target: 'memory' });
    expect(canonical.evaluators[0]).toMatchObject({
      kind: 'llm',
      task: 'extract',
      outputSchemaRef: 'memory-entry-v1',
    });

    const validation = validateRule(canonical, [memoryCapability]);
    expect(validation.valid, validation.errors.join('; ')).toBe(true);

    const restored = canonicalToMemoryRule(canonical);
    expect(restored.key).toBe(definition.key);
    expect(restored.status).toBe('enabled');
    expect(restored.configuration.kinds).toEqual(definition.kinds);
    expect(restored.configuration.maxMemoriesPerRun).toBe(20);
  });

  it('projects disabled status and keywords onto match', () => {
    const canonical = memoryRuleToCanonical({
      id: 'mmrl_x',
      key: 'workflows',
      status: 'disabled',
      configuration: { ...defaultMemoryRuleConfiguration('workflows'), keywords: ['deploy'] },
    });
    expect(canonical.enabled).toBe(false);
    expect(canonical.match?.keywords).toEqual(['deploy']);
    expect(canonicalToMemoryRule(canonical).status).toBe('disabled');
  });
});
