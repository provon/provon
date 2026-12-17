import { describe, expect, it } from 'vitest';
import type { DiagnosticRule } from '@provon/diagnostics/rules/definitions';
import {
  createRuleEditor,
  createRuleEditors,
  createRuleConfigDraft,
  draftPreviewRule,
  draftToConfiguration,
  isRuleEditorDirty,
  isRuleConfigDraftDirty,
  validateRuleConfigDraft,
  withSignalEnabled,
  withSignalSeverity,
} from './rule-config-draft';

function makeRule(overrides: Partial<DiagnosticRule['configuration']> = {}): DiagnosticRule {
  return {
    id: 'rule-1',
    key: 'runtime-reliability',
    name: 'Runtime reliability',
    description: 'desc',
    status: 'enabled',
    categoryKeys: ['runtime-interruption', 'safety-policy-block'],
    configuration: {
      keywords: ['timeout', 'payment failed'],
      minSignalScore: 0.25,
      minDiagnosticConfidence: 0.5,
      recordDestination: 'finding',
      reviewerDiscoveryPolicy: 'candidates_only',
      reviewModel: null,
      signalOverrides: {
        'safety-policy-block': { severity: 'high' },
      },
      lexicon: {},
      ...overrides,
    },
  };
}

describe('createRuleConfigDraft', () => {
  it('seeds textarea text, thresholds, model flag and signal overrides', () => {
    const draft = createRuleConfigDraft(makeRule());
    expect(draft.keywordsText).toBe('timeout\npayment failed');
    expect(draft.minSignalScore).toBe('0.25');
    expect(draft.minDiagnosticConfidence).toBe('0.5');
    expect(draft.recordDestination).toBe('finding');
    expect(draft.useDefaultModel).toBe(true);
    expect(draft.signalOverrides['safety-policy-block']).toEqual({ severity: 'high' });
  });

  it('defaults recording destination to finding when the saved config omits it', () => {
    const rule = makeRule();
    delete (rule.configuration as Partial<DiagnosticRule['configuration']>).recordDestination;
    expect(createRuleConfigDraft(rule).recordDestination).toBe('finding');
  });

  it('treats a concrete review model as "not default"', () => {
    const draft = createRuleConfigDraft(makeRule({ reviewModel: 'openai/gpt-4o' }));
    expect(draft.useDefaultModel).toBe(false);
    expect(draft.reviewModel).toBe('openai/gpt-4o');
  });
});

describe('validateRuleConfigDraft', () => {
  it('accepts unit-interval thresholds', () => {
    const draft = createRuleConfigDraft(makeRule());
    expect(validateRuleConfigDraft(draft)).toEqual({});
  });

  it('rejects out-of-range and non-numeric thresholds', () => {
    const draft = createRuleConfigDraft(makeRule());
    draft.minSignalScore = '1.5';
    draft.minDiagnosticConfidence = 'abc';
    expect(validateRuleConfigDraft(draft)).toEqual({
      minSignalScore: 'Enter a number between 0 and 1.',
      minDiagnosticConfidence: 'Enter a number between 0 and 1.',
    });
  });

  it('requires a model when deployment default is off', () => {
    const draft = createRuleConfigDraft(makeRule());
    draft.useDefaultModel = false;
    draft.reviewModel = '   ';
    expect(validateRuleConfigDraft(draft)).toEqual({
      reviewModel: 'Select a review model or turn on the deployment default.',
    });
  });
});

describe('rule editors', () => {
  it('seeds enabled state and drafts for every rule', () => {
    const enabledRule = makeRule();
    const disabledRule = makeRule({});
    disabledRule.id = 'rule-2';
    disabledRule.status = 'disabled';

    const editors = createRuleEditors([enabledRule, disabledRule]);
    expect(editors['rule-1']?.enabled).toBe(true);
    expect(editors['rule-2']?.enabled).toBe(false);
    expect(createRuleEditor(disabledRule).draft.keywordsText).toBe('timeout\npayment failed');
  });

  it('detects status changes and invalid drafts as dirty', () => {
    const rule = makeRule();
    const editor = createRuleEditor(rule);
    expect(isRuleEditorDirty(rule, editor)).toBe(false);

    editor.enabled = false;
    expect(isRuleEditorDirty(rule, editor)).toBe(true);

    editor.enabled = true;
    editor.draft.minDiagnosticConfidence = null;
    expect(isRuleEditorDirty(rule, editor)).toBe(true);
  });

  it('projects staged values into a coverage rule and NaN for invalid numbers', () => {
    const rule = makeRule();
    const editor = createRuleEditor(rule);
    editor.enabled = false;
    editor.draft.keywordsText = ' staged ';
    editor.draft.minDiagnosticConfidence = null;

    const preview = draftPreviewRule(rule, editor);
    expect(preview.status).toBe('disabled');
    expect(preview.configuration.keywords).toEqual(['staged']);
    expect(Number.isNaN(preview.configuration.minDiagnosticConfidence)).toBe(true);
    expect(preview.configuration.minSignalScore).toBe(0.25);
  });
});

describe('draftToConfiguration', () => {
  it('normalizes keywords and preserves untouched policy fields', () => {
    const rule = makeRule();
    const draft = createRuleConfigDraft(rule);
    draft.keywordsText = ' timeout \n\n payment failed \n';
    const config = draftToConfiguration(rule, draft);
    expect(config.keywords).toEqual(['timeout', 'payment failed']);
    expect(config.recordDestination).toBe('finding');
    expect(config.reviewerDiscoveryPolicy).toBe('candidates_only');
    expect(config.lexicon).toEqual({});
    expect(config.reviewModel).toBeNull();
  });

  it('carries a switched recording destination into the configuration payload', () => {
    const rule = makeRule();
    const draft = createRuleConfigDraft(rule);
    draft.recordDestination = 'trace';
    expect(draftToConfiguration(rule, draft).recordDestination).toBe('trace');
  });

  it('resolves a concrete model only when default is off', () => {
    const rule = makeRule({ reviewModel: 'anthropic/claude' });
    const draft = createRuleConfigDraft(rule);
    draft.useDefaultModel = false;
    draft.reviewModel = '  anthropic/claude-sonnet  ';
    expect(draftToConfiguration(rule, draft).reviewModel).toBe('anthropic/claude-sonnet');
  });
});

describe('isRuleConfigDraftDirty', () => {
  it('is clean for a freshly created draft', () => {
    const rule = makeRule();
    expect(isRuleConfigDraftDirty(rule, createRuleConfigDraft(rule))).toBe(false);
  });

  it('detects keyword, threshold, model and override edits', () => {
    const rule = makeRule();
    const keywordDraft = createRuleConfigDraft(rule);
    keywordDraft.keywordsText = 'other';
    expect(isRuleConfigDraftDirty(rule, keywordDraft)).toBe(true);

    const destinationDraft = createRuleConfigDraft(rule);
    destinationDraft.recordDestination = 'trace';
    expect(isRuleConfigDraftDirty(rule, destinationDraft)).toBe(true);

    const scoreDraft = createRuleConfigDraft(rule);
    scoreDraft.minSignalScore = '0.8';
    expect(isRuleConfigDraftDirty(rule, scoreDraft)).toBe(true);

    const modelDraft = createRuleConfigDraft(rule);
    modelDraft.useDefaultModel = false;
    modelDraft.reviewModel = 'openai/gpt-4o';
    expect(isRuleConfigDraftDirty(rule, modelDraft)).toBe(true);

    const overrideDraft = createRuleConfigDraft(rule);
    overrideDraft.signalOverrides = withSignalEnabled(
      overrideDraft.signalOverrides,
      'runtime-interruption',
      false,
    );
    expect(isRuleConfigDraftDirty(rule, overrideDraft)).toBe(true);
  });

  it('treats re-enabling a default signal as clean', () => {
    const rule = makeRule();
    const draft = createRuleConfigDraft(rule);
    draft.signalOverrides = withSignalEnabled(draft.signalOverrides, 'runtime-interruption', false);
    draft.signalOverrides = withSignalEnabled(draft.signalOverrides, 'runtime-interruption', true);
    expect(isRuleConfigDraftDirty(rule, draft)).toBe(false);
  });
});

describe('signal override helpers', () => {
  it('disables and re-enables a category while preserving severity', () => {
    let overrides = withSignalSeverity({}, 'kind', 'low');
    overrides = withSignalEnabled(overrides, 'kind', false);
    expect(overrides.kind).toEqual({ severity: 'low', enabled: false });
    overrides = withSignalEnabled(overrides, 'kind', true);
    expect(overrides.kind).toEqual({ severity: 'low' });
  });

  it('clears severity and drops an empty override key', () => {
    let overrides = withSignalSeverity({}, 'kind', 'high');
    overrides = withSignalSeverity(overrides, 'kind', undefined);
    expect(overrides.kind).toBeUndefined();
  });
});
