import { describe, expect, it } from 'vitest';
import { guardrailPluginIds } from '../guardrails/guardrail-rules';
import type { GuardrailRule } from '@provon/guardrails/types';
import {
  defaultCheckRuleConfiguration,
  type CheckRule,
  type CheckRuleKey,
} from '@provon/checks/rules/definitions';
import {
  defaultMemoryRuleConfiguration,
  MEMORY_RULE_KEY,
  type MemoryRule,
  type MemoryRuleKey,
} from '@provon/memory';
import {
  buildRoster,
  countAddedByFamily,
  familyFromQueryValue,
  familyToQueryValue,
  groupEntriesByCategory,
  isCheckAdded,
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

function checkRule(
  key: CheckRuleKey,
  status: 'enabled' | 'disabled',
  configuration = defaultCheckRuleConfiguration(key),
): CheckRule {
  return {
    id: `ckrl_test_${key}`,
    key,
    name: key,
    description: key,
    status,
    configuration,
  };
}

const ALL_KEYS: CheckRuleKey[] = [
  'file-naming',
  'required-files',
  'docs-terminology',
  'docs-structure',
  'ui-visual',
];

function allCheckRules(): CheckRule[] {
  return ALL_KEYS.map((key) => checkRule(key, 'enabled'));
}

function memoryRule(
  key: MemoryRuleKey,
  status: 'enabled' | 'disabled',
  configuration = defaultMemoryRuleConfiguration(),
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
  return [memoryRule(MEMORY_RULE_KEY, 'enabled')];
}

describe('rule roster mapping', () => {
  it('maps all 17 guardrail plugins, 5 check rules, and the single memory policy', () => {
    const roster = buildRoster([], allCheckRules(), allMemoryRules());
    expect(roster.filter((entry) => entry.family === 'guardrails')).toHaveLength(17);
    expect(roster.filter((entry) => entry.family === 'checks')).toHaveLength(5);
    expect(roster.filter((entry) => entry.family === 'memory')).toHaveLength(1);
    expect(new Set(roster.map((entry) => entry.uid)).size).toBe(23);
  });

  it('assigns every rule to one of the six categories', () => {
    const roster = buildRoster([], allCheckRules(), allMemoryRules());
    const groups = groupEntriesByCategory(roster);
    const categorized = groups.flatMap((group) => group.entries);
    expect(categorized).toHaveLength(23);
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
    const roster = buildRoster([], allCheckRules(), []);
    const categoryOf = (key: string) => roster.find((entry) => entry.key === key)?.category;
    expect(categoryOf('pii')).toBe('data');
    expect(categoryOf('structured_output')).toBe('data');
    expect(categoryOf('tool_call_denylist')).toBe('tooling');
    expect(categoryOf('file-naming')).toBe('tooling');
    expect(categoryOf('required-files')).toBe('quality');
    expect(categoryOf('docs-terminology')).toBe('quality');
    expect(categoryOf('docs-structure')).toBe('quality');
    expect(categoryOf('ui-visual')).toBe('quality');
    expect(categoryOf('injection')).toBe('security');
    expect(categoryOf('content_safety')).toBe('security');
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

  it('treats an enabled check rule as added', () => {
    expect(isCheckAdded(checkRule('file-naming', 'enabled'))).toBe(true);
  });

  it('hides a disabled default check rule', () => {
    expect(isCheckAdded(checkRule('required-files', 'disabled'))).toBe(false);
  });

  it('keeps a disabled but tuned check rule added', () => {
    const configuration = {
      ...defaultCheckRuleConfiguration('docs-terminology'),
      severity: 'high' as const,
    };
    expect(isCheckAdded(checkRule('docs-terminology', 'disabled', configuration))).toBe(true);
  });
});

describe('filters and search', () => {
  const roster = buildRoster(
    [
      guardrailRule(guardrailPluginIds.pii, true),
      guardrailRule(guardrailPluginIds.content_safety, false),
    ],
    [checkRule('file-naming', 'enabled'), checkRule('required-files', 'disabled')],
    [memoryRule('memory', 'disabled')],
  );

  it('shows only added rules in the active list', () => {
    const visible = selectVisibleEntries(roster, 'all', '');
    const keys = visible.map((entry) => entry.key);
    expect(keys).toContain('pii');
    expect(keys).toContain('file-naming');
    expect(keys).toContain('memory');
    expect(keys).not.toContain('content_safety');
    expect(keys).not.toContain('required-files');
  });

  it('filters by family', () => {
    expect(selectVisibleEntries(roster, 'checks', '').every((e) => e.family === 'checks')).toBe(
      true,
    );
    expect(selectVisibleEntries(roster, 'guardrails', '')).toHaveLength(1);
    expect(selectVisibleEntries(roster, 'memory', '')).toHaveLength(1);
  });

  it('searches label and summary', () => {
    expect(selectCatalogEntries(roster, 'all', 'naming').map((e) => e.key)).toContain(
      'file-naming',
    );
    expect(selectCatalogEntries(roster, 'all', 'zzzz-no-match')).toHaveLength(0);
  });

  it('counts added rules per family', () => {
    expect(countAddedByFamily(roster)).toEqual({ guardrails: 1, checks: 1, memory: 1 });
  });
});

describe('rule family query values', () => {
  it('maps the product-facing query values to internal families', () => {
    expect(familyFromQueryValue('guardrails')).toBe('guardrails');
    expect(familyFromQueryValue('checks')).toBe('checks');
    expect(familyFromQueryValue('memories')).toBe('memory');
  });

  it('treats absent or unknown values as All', () => {
    expect(familyFromQueryValue(null)).toBe('all');
    expect(familyFromQueryValue('')).toBe('all');
    expect(familyFromQueryValue('check')).toBe('all');
    expect(familyFromQueryValue('memory')).toBe('all');
    expect(familyFromQueryValue('nonsense')).toBe('all');
  });

  it('serializes filters back to the product-facing query values', () => {
    expect(familyToQueryValue('guardrails')).toBe('guardrails');
    expect(familyToQueryValue('checks')).toBe('checks');
    expect(familyToQueryValue('memory')).toBe('memories');
    expect(familyToQueryValue('all')).toBeNull();
  });

  it('round-trips every family through the query vocabulary', () => {
    for (const family of ['guardrails', 'checks', 'memory'] as const) {
      expect(familyFromQueryValue(familyToQueryValue(family))).toBe(family);
    }
  });
});

describe('rule family visual code', () => {
  it('maps each family to one distinct glyph and accessible label', () => {
    expect(RULE_FAMILY_ICONS.guardrails).toBeDefined();
    expect(RULE_FAMILY_ICONS.checks).toBeDefined();
    expect(RULE_FAMILY_ICONS.memory).toBeDefined();
    expect(RULE_FAMILY_ICONS.guardrails).not.toBe(RULE_FAMILY_ICONS.checks);
    expect(RULE_FAMILY_ICONS.checks).not.toBe(RULE_FAMILY_ICONS.memory);
    expect(RULE_FAMILY_LABELS.guardrails).toBe('Guardrail rule');
    expect(RULE_FAMILY_LABELS.checks).toBe('Check rule');
    expect(RULE_FAMILY_LABELS.memory).toBe('Memory rule');
  });

  it('does not carry a per-rule icon on roster entries', () => {
    const roster = buildRoster([], allCheckRules(), allMemoryRules());
    for (const entry of roster) {
      expect(entry).not.toHaveProperty('icon');
    }
  });

  it('keeps category glyphs distinct from the guardrails and check family glyphs', () => {
    for (const category of Object.values(RULE_CATEGORIES)) {
      expect(category.icon).not.toBe(RULE_FAMILY_ICONS.guardrails);
      expect(category.icon).not.toBe(RULE_FAMILY_ICONS.checks);
    }
  });
});
