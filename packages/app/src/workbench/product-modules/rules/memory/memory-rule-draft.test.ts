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
    key: 'memory_extraction',
    name: 'Memory extraction',
    description: 'desc',
    status: 'enabled',
    configuration: {
      focusPoints: ['coding style'],
      screeningModel: null,
      extractionModel: null,
      ...overrides,
    },
  };
}

describe('memory rule draft', () => {
  it('maps null model refs to empty automatic strings', () => {
    const draft = createMemoryRuleDraft(makeRule());
    expect(draft.screeningModel).toBe('');
    expect(draft.extractionModel).toBe('');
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

  it('converts blank model strings back to null', () => {
    const config = memoryConfigurationFromDraft({
      focusPoints: ['a'],
      screeningModel: '   ',
      extractionModel: 'model-x',
    });
    expect(config.screeningModel).toBeNull();
    expect(config.extractionModel).toBe('model-x');
  });

  it('requires at least one focus point', () => {
    expect(
      validateMemoryDraft({ focusPoints: [], screeningModel: '', extractionModel: '' }),
    ).not.toBeNull();
    expect(
      validateMemoryDraft({ focusPoints: ['a'], screeningModel: '', extractionModel: '' }),
    ).toBeNull();
  });

  it('detects dirty focus points and model refs', () => {
    const rule = makeRule();
    const clean = createMemoryRuleDraft(rule);
    expect(isMemoryDraftDirty(rule, clean)).toBe(false);

    const changedFocus = { ...clean, focusPoints: ['coding style', 'new habit'] };
    expect(isMemoryDraftDirty(rule, changedFocus)).toBe(true);

    const changedModel = { ...clean, screeningModel: 'cheap' };
    expect(isMemoryDraftDirty(rule, changedModel)).toBe(true);
  });

  it('treats whitespace-only differences as clean but preserves casing', () => {
    const rule = makeRule({ focusPoints: ['React conventions'] });
    const whitespaceDraft = {
      focusPoints: ['  React   conventions '],
      screeningModel: '',
      extractionModel: '',
    };
    expect(isMemoryDraftDirty(rule, whitespaceDraft)).toBe(false);

    // Normalization de-duplicates case-insensitively but keeps first casing,
    // so a casing-only rewrite is still a persisted text change.
    const casingDraft = {
      focusPoints: ['react conventions'],
      screeningModel: '',
      extractionModel: '',
    };
    expect(isMemoryDraftDirty(rule, casingDraft)).toBe(true);
  });
});
