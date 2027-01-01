import { describe, expect, it } from 'vitest';
import {
  defaultGuideConfiguration,
  hashBuiltinGuideId,
  type Guide,
  type GuideKey,
} from '@provon/guides/definitions';
import {
  createRuleConfigDraft,
  createRuleEditor,
  draftToConfiguration,
  isRuleConfigDraftDirty,
  isRuleEditorDirty,
  validateRuleConfigDraft,
} from './rule-config-draft';

function rule(key: GuideKey): Guide {
  return {
    id: hashBuiltinGuideId('org-1', key),
    key,
    name: key,
    description: key,
    status: 'enabled',
    configuration: defaultGuideConfiguration(key),
  };
}

describe('guide config draft', () => {
  it('round-trips every built-in configuration without becoming dirty', () => {
    for (const key of [
      'file-naming',
      'required-files',
      'docs-terminology',
      'docs-structure',
      'ui-visual',
    ] as const) {
      const checkRule = rule(key);
      const draft = createRuleConfigDraft(checkRule);
      expect(draftToConfiguration(checkRule, draft)).toEqual(checkRule.configuration);
      expect(isRuleConfigDraftDirty(checkRule, draft)).toBe(false);
      expect(validateRuleConfigDraft(checkRule, draft)).toEqual({});
    }
  });

  it('marks a configuration change dirty and validates regex conventions', () => {
    const checkRule = rule('file-naming');
    const editor = createRuleEditor(checkRule);
    editor.draft.convention = 'regex';
    editor.draft.regex = '[';
    expect(validateRuleConfigDraft(checkRule, editor.draft).regex).toBeDefined();
    editor.draft.regex = '^[a-z]+$';
    expect(validateRuleConfigDraft(checkRule, editor.draft)).toEqual({});
    expect(isRuleEditorDirty(checkRule, editor)).toBe(true);
    expect(draftToConfiguration(checkRule, editor.draft)).toMatchObject({
      key: 'file-naming',
      convention: 'regex',
      regex: '^[a-z]+$',
    });
  });

  it('validates terminology rows', () => {
    const checkRule = rule('docs-terminology');
    const editor = createRuleEditor(checkRule);
    editor.draft.terms = [{ prefer: 'Provon', avoidText: '' }];
    expect(validateRuleConfigDraft(checkRule, editor.draft).terms).toBeDefined();
    editor.draft.terms = [{ prefer: 'Provon', avoidText: 'provon app, provon-cli' }];
    expect(validateRuleConfigDraft(checkRule, editor.draft)).toEqual({});
    expect(draftToConfiguration(checkRule, editor.draft)).toMatchObject({
      key: 'docs-terminology',
      terms: [{ prefer: 'Provon', avoid: ['provon app', 'provon-cli'] }],
    });
  });

  it('validates and round-trips a custom guide configuration', () => {
    const custom: Guide = {
      id: 'gudfcustomguide01',
      key: 'custom',
      name: 'Release notes',
      description: 'Summarize user-visible changes.',
      status: 'enabled',
      configuration: {
        key: 'custom',
        title: 'Release notes',
        instruction: 'Summarize user-visible changes.',
        include: ['docs/**/*.md'],
        exclude: [],
      },
    };
    const draft = createRuleConfigDraft(custom);
    expect(draftToConfiguration(custom, draft)).toEqual(custom.configuration);
    expect(validateRuleConfigDraft(custom, draft)).toEqual({});

    draft.title = '';
    draft.instruction = '';
    expect(validateRuleConfigDraft(custom, draft)).toMatchObject({
      title: expect.any(String),
      instruction: expect.any(String),
    });
  });
});
