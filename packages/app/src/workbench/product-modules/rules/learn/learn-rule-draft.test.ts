import { describe, expect, it } from 'vitest';
import { MAX_FOCUS_POINTS } from '@provon/memory';
import type { MemoryRule } from '@provon/memory';
import {
  createLearnRuleDraft,
  isLearnDraftDirty,
  learnConfigurationFromDraft,
  normalizeLearnFocusPoints,
  validateLearnDraft,
} from './learn-rule-draft';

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

describe('learn rule draft', () => {
  it('maps an unpinned model ref to the Auto Router option value', () => {
    expect(createLearnRuleDraft(makeRule()).extractionModel).toBe('auto');
    expect(createLearnRuleDraft(makeRule({ extractionModel: 'auto' })).extractionModel).toBe(
      'auto',
    );
    expect(createLearnRuleDraft(makeRule({ extractionModel: 'model-x' })).extractionModel).toBe(
      'model-x',
    );
  });

  it('normalizes whitespace, de-duplicates case-insensitively and caps length', () => {
    const points = normalizeLearnFocusPoints([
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
    const points = normalizeLearnFocusPoints(
      Array.from({ length: MAX_FOCUS_POINTS + 20 }, (_, index) => `focus ${index}`),
    );
    expect(points).toHaveLength(MAX_FOCUS_POINTS);
  });

  it('converts blank or Auto model values back to null', () => {
    expect(
      learnConfigurationFromDraft({ focusPoints: ['a'], extractionModel: '   ' }).extractionModel,
    ).toBeNull();
    expect(
      learnConfigurationFromDraft({ focusPoints: ['a'], extractionModel: 'auto' }).extractionModel,
    ).toBeNull();
    expect(
      learnConfigurationFromDraft({ focusPoints: ['a'], extractionModel: 'model-x' })
        .extractionModel,
    ).toBe('model-x');
  });

  it('requires at least one focus point', () => {
    expect(validateLearnDraft({ focusPoints: [], extractionModel: 'auto' })).not.toBeNull();
    expect(validateLearnDraft({ focusPoints: ['a'], extractionModel: 'auto' })).toBeNull();
  });

  it('detects dirty focus points and model refs', () => {
    const rule = makeRule();
    const clean = createLearnRuleDraft(rule);
    expect(isLearnDraftDirty(rule, clean)).toBe(false);

    const changedFocus = { ...clean, focusPoints: ['coding style', 'new habit'] };
    expect(isLearnDraftDirty(rule, changedFocus)).toBe(true);

    const changedModel = { ...clean, extractionModel: 'strong' };
    expect(isLearnDraftDirty(rule, changedModel)).toBe(true);
  });

  it('treats Auto, blank and whitespace-only differences as clean but preserves casing', () => {
    const rule = makeRule({ focusPoints: ['React conventions'] });
    expect(
      isLearnDraftDirty(rule, { focusPoints: ['React conventions'], extractionModel: 'auto' }),
    ).toBe(false);
    expect(
      isLearnDraftDirty(rule, { focusPoints: ['React conventions'], extractionModel: 'AUTO' }),
    ).toBe(false);
    expect(
      isLearnDraftDirty(rule, { focusPoints: ['React conventions'], extractionModel: '' }),
    ).toBe(false);
    const whitespaceDraft = {
      focusPoints: ['  React   conventions '],
      extractionModel: 'auto',
    };
    expect(isLearnDraftDirty(rule, whitespaceDraft)).toBe(false);

    // Normalization de-duplicates case-insensitively but keeps first casing,
    // so a casing-only rewrite is still a persisted text change.
    const casingDraft = {
      focusPoints: ['react conventions'],
      extractionModel: 'auto',
    };
    expect(isLearnDraftDirty(rule, casingDraft)).toBe(true);
  });
});
