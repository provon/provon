import { describe, expect, it } from 'vitest';
import {
  defaultCheckRuleConfiguration,
  hashBuiltinCheckRuleId,
  type CheckRule,
  type CheckRuleKey,
} from '@provon/checks/rules/definitions';
import {
  createRuleConfigDraft,
  createRuleEditor,
  draftToConfiguration,
  isRuleConfigDraftDirty,
  isRuleEditorDirty,
  validateRuleConfigDraft,
} from './rule-config-draft';

function rule(key: CheckRuleKey): CheckRule {
  return {
    id: hashBuiltinCheckRuleId('project-1', key),
    key,
    name: key,
    description: key,
    status: 'enabled',
    configuration: defaultCheckRuleConfiguration(key),
  };
}

describe('check rule config draft', () => {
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
});
