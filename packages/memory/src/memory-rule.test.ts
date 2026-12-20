import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MEMORY_FOCUS_POINTS,
  MEMORY_RULE_DEFINITION,
  MEMORY_RULE_KEY,
  defaultMemoryRuleConfiguration,
  MAX_FOCUS_POINTS,
  normalizeMemoryRuleConfiguration,
  resolveMemoryRuleConfiguration,
} from './memory-rule.js';

describe('memory policy definition', () => {
  it('ships a single stable policy with recommended focus points', () => {
    expect(MEMORY_RULE_KEY).toBe('memory');
    expect(MEMORY_RULE_DEFINITION.key).toBe('memory');
    expect(DEFAULT_MEMORY_FOCUS_POINTS.length).toBeGreaterThanOrEqual(10);
  });

  it('returns an independent default configuration copy', () => {
    const a = defaultMemoryRuleConfiguration();
    const b = defaultMemoryRuleConfiguration();
    a.focusPoints.push('mutated');
    expect(b.focusPoints).not.toContain('mutated');
    expect(a.screeningModel).toBeNull();
    expect(a.extractionModel).toBeNull();
  });
});

describe('normalizeMemoryRuleConfiguration', () => {
  it('normalizes focus points (trim, collapse whitespace, dedupe case-insensitively)', () => {
    const config = normalizeMemoryRuleConfiguration({
      focusPoints: ['  React  ', 'react', 'Build   commands', ''],
    });
    expect(config.focusPoints).toEqual(['React', 'Build commands']);
  });

  it('caps the number and length of focus points', () => {
    const many = Array.from({ length: MAX_FOCUS_POINTS + 50 }, (_, i) => `focus point number ${i}`);
    const config = normalizeMemoryRuleConfiguration({ focusPoints: many });
    expect(config.focusPoints).toHaveLength(MAX_FOCUS_POINTS);

    const long = normalizeMemoryRuleConfiguration({ focusPoints: ['x'.repeat(300)] });
    expect(long.focusPoints[0]).toHaveLength(200);
  });

  it('normalizes model refs and drops removed expert fields', () => {
    const config = normalizeMemoryRuleConfiguration(
      JSON.parse(
        '{"screeningModel":"  cheap-model ","extractionModel":"","keywords":["x"],"kinds":["workflow"],"ttlDays":30}',
      ),
    );
    expect(config.screeningModel).toBe('cheap-model');
    expect(config.extractionModel).toBeNull();
    expect('keywords' in config).toBe(false);
    expect('kinds' in config).toBe(false);
    expect('ttlDays' in config).toBe(false);
  });

  it('fills recommended focus points when the resolved list is empty', () => {
    const resolved = resolveMemoryRuleConfiguration({ focusPoints: [] });
    expect(resolved.focusPoints).toEqual([...DEFAULT_MEMORY_FOCUS_POINTS]);
  });
});
