import { describe, expect, it } from 'vitest';
import { MAX_FOCUS_POINTS } from '@provon/memory';
import type { MemoryRule } from '@provon/memory';
import {
  createMemoryRuleDraft,
  isMemoryDraftDirty,
  memoryConfigurationFromDraft,
  normalizeMemoryFocusPoints,
  validateMemoryDraft,
} from './memory-rule-draft';

function makeRule(overrides: Partial<MemoryRule['configuration']> = {}): MemoryRule {
  return {
    id: 'mem_1',
    key: 'memory',
    name: 'Memory extraction',
    description: 'desc',
    status: 'enabled',
    configuration: {
      focusPoints: ['coding style'],
      extractionModel: null,
      ...overrides,
    },
  };
}

describe('memory rule draft', () => {
  it('maps an unpinned model ref to the Auto Router option value', () => {
    expect(createMemoryRuleDraft(makeRule()).extractionModel).toBe('auto');
    expect(createMemoryRuleDraft(makeRule({ extractionModel: 'auto' })).extractionModel).toBe(
      'auto',
    );
    expect(createMemoryRuleDraft(makeRule({ extractionModel: 'model-x' })).extractionModel).toBe(
      'model-x',
    );
  });

  it('normalizes whitespace, de-duplicates case-insensitively and caps length', () => {
    const points = normalizeMemoryFocusPoints([
      '  React   conventions  ',
      'react conventions',
      'build\tcommands',
      '',
      'x'.repeat(260),
    ]);
    expect(points[0]).toBe('React conventions');
    expect(points[1]).toBe('build commands');
    expect(points[2]).toHaveLength(200);
    expect(points).toHaveLength(3);
  });

  it('caps the number of focus points', () => {
    const points = normalizeMemoryFocusPoints(
      Array.from({ length: MAX_FOCUS_POINTS + 20 }, (_, index) => `focus ${index}`),
    );
    expect(points).toHaveLength(MAX_FOCUS_POINTS);
  });

  it('converts blank or Auto model values back to null', () => {
    expect(
      memoryConfigurationFromDraft({ focusPoints: ['a'], extractionModel: '   ' }).extractionModel,
    ).toBeNull();
    expect(
      memoryConfigurationFromDraft({ focusPoints: ['a'], extractionModel: 'auto' }).extractionModel,
    ).toBeNull();
    expect(
      memoryConfigurationFromDraft({ focusPoints: ['a'], extractionModel: 'model-x' })
        .extractionModel,
    ).toBe('model-x');
  });

  it('requires at least one focus point', () => {
    expect(validateMemoryDraft({ focusPoints: [], extractionModel: 'auto' })).not.toBeNull();
    expect(validateMemoryDraft({ focusPoints: ['a'], extractionModel: 'auto' })).toBeNull();
  });

  it('detects dirty focus points and model refs', () => {
    const rule = makeRule();
    const clean = createMemoryRuleDraft(rule);
    expect(isMemoryDraftDirty(rule, clean)).toBe(false);

    const changedFocus = { ...clean, focusPoints: ['coding style', 'new habit'] };
    expect(isMemoryDraftDirty(rule, changedFocus)).toBe(true);

    const changedModel = { ...clean, extractionModel: 'strong' };
    expect(isMemoryDraftDirty(rule, changedModel)).toBe(true);
  });

  it('treats Auto, blank and whitespace-only differences as clean but preserves casing', () => {
    const rule = makeRule({ focusPoints: ['React conventions'] });
    expect(
      isMemoryDraftDirty(rule, { focusPoints: ['React conventions'], extractionModel: 'auto' }),
    ).toBe(false);
    expect(
      isMemoryDraftDirty(rule, { focusPoints: ['React conventions'], extractionModel: 'AUTO' }),
    ).toBe(false);
    expect(
      isMemoryDraftDirty(rule, { focusPoints: ['React conventions'], extractionModel: '' }),
    ).toBe(false);
    const whitespaceDraft = {
      focusPoints: ['  React   conventions '],
      extractionModel: 'auto',
    };
    expect(isMemoryDraftDirty(rule, whitespaceDraft)).toBe(false);

    // Normalization de-duplicates case-insensitively but keeps first casing,
    // so a casing-only rewrite is still a persisted text change.
    const casingDraft = {
      focusPoints: ['react conventions'],
      extractionModel: 'auto',
    };
    expect(isMemoryDraftDirty(rule, casingDraft)).toBe(true);
  });
});
