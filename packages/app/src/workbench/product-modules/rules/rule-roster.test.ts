import { describe, expect, it } from 'vitest';
import { guardrailPluginIds } from '../guardrails/guardrail-rules';
import type { GuardrailRule } from '@provon/guardrails/types';
import {
  defaultDiagnosticRuleConfiguration,
  type DiagnosticRule,
  type DiagnosticRuleKey,
} from '@provon/diagnostics/rules/definitions';
import {
  defaultMemoryRuleConfiguration,
  MEMORY_RULE_KEYS,
  type MemoryRule,
  type MemoryRuleKey,
} from '@provon/memory';
import {
  buildRoster,
  countAddedByFamily,
  familyFromQueryValue,
  familyToQueryValue,
  groupEntriesByCategory,
  isDiagnosisAdded,
  isMemoryAdded,
  RULE_FAMILY_ICONS,
  RULE_FAMILY_LABELS,
  RULE_CATEGORIES,
  selectCatalogEntries,
  selectVisibleEntries,
} from './rule-roster';

function guardrailRule(
  id: string,
  enabled: boolean,
  config: Record<string, unknown> = {},
): GuardrailRule {
  return { id, enabled, priority: 0, config } as GuardrailRule;
}

function diagnosticRule(
  key: DiagnosticRuleKey,
  status: 'enabled' | 'disabled',
  configuration = defaultDiagnosticRuleConfiguration(),
): DiagnosticRule {
  return {
    id: `dgrl_test_${key}`,
    key,
    name: key,
    description: key,
    status,
    categoryKeys: [],
    configuration,
  };
}

const ALL_KEYS: DiagnosticRuleKey[] = [
  'runtime-reliability',
  'tool-correctness',
  'task-fulfillment',
  'answer-grounding',
  'safety',
];

function allDiagnosticRules(): DiagnosticRule[] {
  return ALL_KEYS.map((key) => diagnosticRule(key, 'enabled'));
}

function memoryRule(
  key: MemoryRuleKey,
  status: 'enabled' | 'disabled',
  configuration = defaultMemoryRuleConfiguration(key),
): MemoryRule {
  return {
    id: `memrl_${key}`,
    key,
    name: key,
    description: key,
    status,
    configuration,
  };
}

function allMemoryRules(): MemoryRule[] {
  return MEMORY_RULE_KEYS.map((key) => memoryRule(key, 'enabled'));
}

describe('rule roster mapping', () => {
  it('maps all 17 guardrail plugins, 5 diagnosis families, and 5 memory rules', () => {
    const roster = buildRoster([], allDiagnosticRules(), allMemoryRules());
    expect(roster.filter((entry) => entry.family === 'guardrails')).toHaveLength(17);
    expect(roster.filter((entry) => entry.family === 'diagnosis')).toHaveLength(5);
    expect(roster.filter((entry) => entry.family === 'memory')).toHaveLength(5);
    expect(new Set(roster.map((entry) => entry.uid)).size).toBe(27);
  });

  it('assigns every rule to one of the six categories', () => {
    const roster = buildRoster([], allDiagnosticRules(), allMemoryRules());
    const groups = groupEntriesByCategory(roster);
    const categorized = groups.flatMap((group) => group.entries);
    expect(categorized).toHaveLength(27);
    expect(groups.map((group) => group.category.id)).toEqual([
      'data',
      'tooling',
      'security',
      'quality',
      'memory',
      'budget',
    ]);
  });

  it('places memory rules in the memory category', () => {
    const roster = buildRoster([], [], allMemoryRules());
    for (const entry of roster.filter((item) => item.family === 'memory')) {
      expect(entry.category).toBe('memory');
    }
  });

  it('places the mixed families in the confirmed categories', () => {
    const roster = buildRoster([], allDiagnosticRules(), []);
    const categoryOf = (key: string) => roster.find((entry) => entry.key === key)?.category;
    expect(categoryOf('pii')).toBe('data');
    expect(categoryOf('structured_output')).toBe('data');
    expect(categoryOf('tool_call_denylist')).toBe('tooling');
    expect(categoryOf('tool-correctness')).toBe('tooling');
    expect(categoryOf('runtime-reliability')).toBe('tooling');
    expect(categoryOf('injection')).toBe('security');
    expect(categoryOf('safety')).toBe('security');
    expect(categoryOf('task-fulfillment')).toBe('quality');
    expect(categoryOf('answer-grounding')).toBe('quality');
    expect(categoryOf('estimated_input_tokens')).toBe('budget');
  });
});

describe('presence / add state', () => {
  it('hides a disabled default guardrail rule but shows an enabled one', () => {
    const roster = buildRoster(
      [
        guardrailRule(guardrailPluginIds.pii, true, { action: 'transform' }),
        guardrailRule(guardrailPluginIds.content_safety, false, { action: 'block' }),
      ],
      [],
      [],
    );
    const pii = roster.find((entry) => entry.key === 'pii')!;
    const contentSafety = roster.find((entry) => entry.key === 'content_safety')!;
    expect(pii.added).toBe(true);
    expect(pii.enabled).toBe(true);
    expect(contentSafety.added).toBe(false);
  });

  it('keeps a disabled but customized guardrail rule added', () => {
    const roster = buildRoster(
      [guardrailRule(guardrailPluginIds.pii, false, { action: 'block', categories: ['email'] })],
      [],
      [],
    );
    expect(roster.find((entry) => entry.key === 'pii')?.added).toBe(true);
  });

  it('treats an enabled diagnosis family as added', () => {
    expect(isDiagnosisAdded(diagnosticRule('safety', 'enabled'))).toBe(true);
  });

  it('hides a disabled default diagnosis family', () => {
    expect(isDiagnosisAdded(diagnosticRule('answer-grounding', 'disabled'))).toBe(false);
  });

  it('keeps a disabled but tuned diagnosis family added', () => {
    const configuration = {
      ...defaultDiagnosticRuleConfiguration(),
      minSignalScore: 0.18,
    };
    expect(isDiagnosisAdded(diagnosticRule('tool-correctness', 'disabled', configuration))).toBe(
      true,
    );
  });

  it('treats an enabled memory rule as added', () => {
    expect(isMemoryAdded(memoryRule('user-preferences', 'enabled'))).toBe(true);
  });

  it('hides a disabled default memory rule', () => {
    expect(isMemoryAdded(memoryRule('workflows', 'disabled'))).toBe(false);
  });

  it('keeps a disabled but tuned memory rule added', () => {
    const configuration = {
      ...defaultMemoryRuleConfiguration('workflows'),
      minConfidence: 0.9,
    };
    expect(isMemoryAdded(memoryRule('workflows', 'disabled', configuration))).toBe(true);
  });
});

describe('filters and search', () => {
  const roster = buildRoster(
    [
      guardrailRule(guardrailPluginIds.pii, true),
      guardrailRule(guardrailPluginIds.content_safety, false),
    ],
    [diagnosticRule('safety', 'enabled'), diagnosticRule('answer-grounding', 'disabled')],
    [memoryRule('user-preferences', 'enabled'), memoryRule('workflows', 'disabled')],
  );

  it('shows only added rules in the active list', () => {
    const visible = selectVisibleEntries(roster, 'all', '');
    const keys = visible.map((entry) => entry.key);
    expect(keys).toContain('pii');
    expect(keys).toContain('safety');
    expect(keys).toContain('user-preferences');
    expect(keys).not.toContain('content_safety');
    expect(keys).not.toContain('answer-grounding');
    expect(keys).not.toContain('workflows');
  });

  it('filters by family', () => {
    expect(
      selectVisibleEntries(roster, 'diagnosis', '').every((e) => e.family === 'diagnosis'),
    ).toBe(true);
    expect(selectVisibleEntries(roster, 'guardrails', '')).toHaveLength(1);
    expect(selectVisibleEntries(roster, 'memory', '')).toHaveLength(1);
  });

  it('searches label and summary', () => {
    expect(selectCatalogEntries(roster, 'all', 'grounding').map((e) => e.key)).toContain(
      'answer-grounding',
    );
    expect(selectCatalogEntries(roster, 'all', 'zzzz-no-match')).toHaveLength(0);
  });

  it('counts added rules per family', () => {
    expect(countAddedByFamily(roster)).toEqual({ guardrails: 1, diagnosis: 1, memory: 1 });
  });
});

describe('rule family query values', () => {
  it('maps the product-facing query values to internal families', () => {
    expect(familyFromQueryValue('guardrails')).toBe('guardrails');
    expect(familyFromQueryValue('diagnostics')).toBe('diagnosis');
    expect(familyFromQueryValue('memories')).toBe('memory');
  });

  it('treats absent or unknown values as All', () => {
    expect(familyFromQueryValue(null)).toBe('all');
    expect(familyFromQueryValue('')).toBe('all');
    expect(familyFromQueryValue('diagnosis')).toBe('all');
    expect(familyFromQueryValue('memory')).toBe('all');
    expect(familyFromQueryValue('nonsense')).toBe('all');
  });

  it('serializes filters back to the product-facing query values', () => {
    expect(familyToQueryValue('guardrails')).toBe('guardrails');
    expect(familyToQueryValue('diagnosis')).toBe('diagnostics');
    expect(familyToQueryValue('memory')).toBe('memories');
    expect(familyToQueryValue('all')).toBeNull();
  });

  it('round-trips every family through the query vocabulary', () => {
    for (const family of ['guardrails', 'diagnosis', 'memory'] as const) {
      expect(familyFromQueryValue(familyToQueryValue(family))).toBe(family);
    }
  });
});

describe('rule family visual code', () => {
  it('maps each family to one distinct glyph and accessible label', () => {
    expect(RULE_FAMILY_ICONS.guardrails).toBeDefined();
    expect(RULE_FAMILY_ICONS.diagnosis).toBeDefined();
    expect(RULE_FAMILY_ICONS.memory).toBeDefined();
    expect(RULE_FAMILY_ICONS.guardrails).not.toBe(RULE_FAMILY_ICONS.diagnosis);
    expect(RULE_FAMILY_ICONS.diagnosis).not.toBe(RULE_FAMILY_ICONS.memory);
    expect(RULE_FAMILY_LABELS.guardrails).toBe('Guardrail rule');
    expect(RULE_FAMILY_LABELS.diagnosis).toBe('Diagnostic rule');
    expect(RULE_FAMILY_LABELS.memory).toBe('Memory rule');
  });

  it('does not carry a per-rule icon on roster entries', () => {
    const roster = buildRoster([], allDiagnosticRules(), allMemoryRules());
    for (const entry of roster) {
      expect(entry).not.toHaveProperty('icon');
    }
  });

  it('keeps category glyphs distinct from the guardrails and diagnosis family glyphs', () => {
    for (const category of Object.values(RULE_CATEGORIES)) {
      expect(category.icon).not.toBe(RULE_FAMILY_ICONS.guardrails);
      expect(category.icon).not.toBe(RULE_FAMILY_ICONS.diagnosis);
    }
  });
});
