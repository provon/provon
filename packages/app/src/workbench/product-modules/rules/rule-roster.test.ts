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
  isGuideAdded,
  RULE_FAMILY_ICONS,
  RULE_FAMILY_LABELS,
  RULE_CATEGORIES,
  selectCatalogEntries,
  selectVisibleEntries,
} from './rule-roster';

function enforceRule(
  id: string,
  enabled: boolean,
  config: Record<string, unknown> = {},
): GuardrailRule {
  return { id, enabled, priority: 0, config } as GuardrailRule;
}

function guideRule(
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

function allGuideRules(): CheckRule[] {
  return ALL_KEYS.map((key) => guideRule(key, 'enabled'));
}

function learnRule(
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

function allLearnRules(): MemoryRule[] {
  return [learnRule(MEMORY_RULE_KEY, 'enabled')];
}

describe('rule roster mapping', () => {
  it('maps all 17 enforce plugins, 5 guide rules, and the single learn policy', () => {
    const roster = buildRoster([], allGuideRules(), allLearnRules());
    expect(roster.filter((entry) => entry.family === 'enforce')).toHaveLength(17);
    expect(roster.filter((entry) => entry.family === 'guide')).toHaveLength(5);
    expect(roster.filter((entry) => entry.family === 'learn')).toHaveLength(1);
    expect(new Set(roster.map((entry) => entry.uid)).size).toBe(23);
  });

  it('assigns every rule to one of the six categories', () => {
    const roster = buildRoster([], allGuideRules(), allLearnRules());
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

  it('places learn rules in the memory category', () => {
    const roster = buildRoster([], [], allLearnRules());
    for (const entry of roster.filter((item) => item.family === 'learn')) {
      expect(entry.category).toBe('memory');
    }
  });

  it('places the mixed families in the confirmed categories', () => {
    const roster = buildRoster([], allGuideRules(), []);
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
        enforceRule(guardrailPluginIds.pii, true, { action: 'transform' }),
        enforceRule(guardrailPluginIds.content_safety, false, { action: 'block' }),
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
      [enforceRule(guardrailPluginIds.pii, false, { action: 'block', categories: ['email'] })],
      [],
      [],
    );
    expect(roster.find((entry) => entry.key === 'pii')?.added).toBe(true);
  });

  it('treats an enabled guide rule as added', () => {
    expect(isGuideAdded(guideRule('file-naming', 'enabled'))).toBe(true);
  });

  it('hides a disabled default guide rule', () => {
    expect(isGuideAdded(guideRule('required-files', 'disabled'))).toBe(false);
  });

  it('keeps a disabled but tuned guide rule added', () => {
    const configuration = {
      ...defaultCheckRuleConfiguration('docs-terminology'),
      severity: 'high' as const,
    };
    expect(isGuideAdded(guideRule('docs-terminology', 'disabled', configuration))).toBe(true);
  });
});

describe('filters and search', () => {
  const roster = buildRoster(
    [
      enforceRule(guardrailPluginIds.pii, true),
      enforceRule(guardrailPluginIds.content_safety, false),
    ],
    [guideRule('file-naming', 'enabled'), guideRule('required-files', 'disabled')],
    [learnRule('memory', 'disabled')],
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
    expect(selectVisibleEntries(roster, 'guide', '').every((e) => e.family === 'guide')).toBe(true);
    expect(selectVisibleEntries(roster, 'enforce', '')).toHaveLength(1);
    expect(selectVisibleEntries(roster, 'learn', '')).toHaveLength(1);
  });

  it('searches label and summary', () => {
    expect(selectCatalogEntries(roster, 'all', 'naming').map((e) => e.key)).toContain(
      'file-naming',
    );
    expect(selectCatalogEntries(roster, 'all', 'zzzz-no-match')).toHaveLength(0);
  });

  it('counts added rules per family', () => {
    expect(countAddedByFamily(roster)).toEqual({ enforce: 1, guide: 1, learn: 1 });
  });
});

describe('rule family query values', () => {
  it('accepts the three family ids as query values', () => {
    expect(familyFromQueryValue('enforce')).toBe('enforce');
    expect(familyFromQueryValue('guide')).toBe('guide');
    expect(familyFromQueryValue('learn')).toBe('learn');
  });

  it('treats absent or unknown values as All', () => {
    expect(familyFromQueryValue(null)).toBe('all');
    expect(familyFromQueryValue('')).toBe('all');
    expect(familyFromQueryValue('guardrails')).toBe('all');
    expect(familyFromQueryValue('checks')).toBe('all');
    expect(familyFromQueryValue('memory')).toBe('all');
    expect(familyFromQueryValue('nonsense')).toBe('all');
  });

  it('serializes filters back to the family id', () => {
    expect(familyToQueryValue('enforce')).toBe('enforce');
    expect(familyToQueryValue('guide')).toBe('guide');
    expect(familyToQueryValue('learn')).toBe('learn');
    expect(familyToQueryValue('all')).toBeNull();
  });

  it('round-trips every family through the query vocabulary', () => {
    for (const family of ['enforce', 'guide', 'learn'] as const) {
      expect(familyFromQueryValue(familyToQueryValue(family))).toBe(family);
    }
  });
});

describe('rule family visual code', () => {
  it('maps each family to one distinct glyph and accessible label', () => {
    expect(RULE_FAMILY_ICONS.enforce).toBeDefined();
    expect(RULE_FAMILY_ICONS.guide).toBeDefined();
    expect(RULE_FAMILY_ICONS.learn).toBeDefined();
    expect(RULE_FAMILY_ICONS.enforce).not.toBe(RULE_FAMILY_ICONS.guide);
    expect(RULE_FAMILY_ICONS.guide).not.toBe(RULE_FAMILY_ICONS.learn);
    expect(RULE_FAMILY_LABELS.enforce).toBe('Enforce rule');
    expect(RULE_FAMILY_LABELS.guide).toBe('Guide rule');
    expect(RULE_FAMILY_LABELS.learn).toBe('Learn rule');
  });

  it('does not carry a per-rule icon on roster entries', () => {
    const roster = buildRoster([], allGuideRules(), allLearnRules());
    for (const entry of roster) {
      expect(entry).not.toHaveProperty('icon');
    }
  });

  it('keeps category glyphs distinct from the enforce and guide family glyphs', () => {
    for (const category of Object.values(RULE_CATEGORIES)) {
      expect(category.icon).not.toBe(RULE_FAMILY_ICONS.enforce);
      expect(category.icon).not.toBe(RULE_FAMILY_ICONS.guide);
    }
  });
});
