import { describe, expect, it } from 'vitest';
import {
  BUILTIN_MEMORY_RULES,
  defaultMemoryRuleConfiguration,
  isMemoryRuleKey,
  normalizeMemoryRuleConfiguration,
} from './memory-rule.js';

describe('memory rule definitions', () => {
  it('ships a stable built-in catalog with valid keys', () => {
    expect(BUILTIN_MEMORY_RULES.length).toBeGreaterThanOrEqual(4);
    for (const definition of BUILTIN_MEMORY_RULES) {
      expect(isMemoryRuleKey(definition.key)).toBe(true);
      expect(definition.kinds.length).toBeGreaterThan(0);
      expect(definition.defaultConfiguration.kinds).toEqual([...definition.kinds]);
    }
  });

  it('returns an independent default configuration copy', () => {
    const a = defaultMemoryRuleConfiguration('user-preferences');
    const b = defaultMemoryRuleConfiguration('user-preferences');
    a.focus.push('mutated');
    expect(b.focus).not.toContain('mutated');
  });
});

describe('normalizeMemoryRuleConfiguration', () => {
  it('normalizes keywords and focus (trim, dedupe, NFKC)', () => {
    const config = normalizeMemoryRuleConfiguration({
      keywords: ['  React  ', 'react', ''],
      focus: ['  Tests ', 'Tests'],
    });
    expect(config.keywords).toEqual(['React']);
    expect(config.focus).toEqual(['Tests']);
  });

  it('rejects unknown kinds and falls back to the provided kinds', () => {
    const config = normalizeMemoryRuleConfiguration({ kinds: ['not-a-kind', 'user_preference'] }, [
      'project_convention',
    ]);
    expect(config.kinds).toEqual(['user_preference']);

    const empty = normalizeMemoryRuleConfiguration({ kinds: [] }, ['workflow']);
    expect(empty.kinds).toEqual(['workflow']);
  });

  it('clamps confidence, run size, and TTL', () => {
    const config = normalizeMemoryRuleConfiguration({
      minConfidence: 2,
      maxMemoriesPerRun: 99999,
      ttlDays: -5,
    });
    expect(config.minConfidence).toBe(1);
    expect(config.maxMemoriesPerRun).toBe(100);
    expect(config.ttlDays).toBeNull();
  });

  it('drops the removed merge policy from stale wire input and normalizes model ref', () => {
    // Simulates an older stored/patched configuration that still carries mergeStrategy.
    const config = normalizeMemoryRuleConfiguration(
      JSON.parse('{"mergeStrategy":"append","extractionModel":"  model-x  "}'),
    );
    expect('mergeStrategy' in config).toBe(false);
    expect(config.extractionModel).toBe('model-x');
  });
});
